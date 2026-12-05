// Build with:
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe /out:workspace-antigravity-setup.exe /r:System.Windows.Forms.dll workspace-antigravity-setup.cs
//
// Mirrors workspace-codex-setup.exe: reads the 1024-byte setup footer appended
// at download time, asks the user to confirm, downloads antigravity-connect.ps1
// from the server, and runs it in PowerShell with -Installer -SetupFile.

using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class AntigravitySetup
{
    private const string MagicHeader = "OCTOP-ANTIGRAVITY-SETUP-1";
    private const int FooterSize = 1024;

    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        string exePath = Process.GetCurrentProcess().MainModule.FileName;
        string siblingSetupJson = Path.Combine(Path.GetDirectoryName(exePath), "setup.json");
        string setupFile = File.Exists(siblingSetupJson) ? siblingSetupJson : exePath;
        string server;
        try
        {
            server = File.Exists(siblingSetupJson)
                ? ReadServerFromJson(File.ReadAllText(siblingSetupJson, Encoding.UTF8))
                : ReadServerFromFooter(exePath);
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                "安装包信息不完整，请解压完整压缩包后运行，或在工作台重新下载。\n\n" + ex.Message,
                "Workspace Antigravity Connector",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 1;
        }

        string existingConfig = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            ".octop-antigravity",
            "connector.json"
        );
        bool isUpdate = File.Exists(existingConfig);
        DialogResult confirm = MessageBox.Show(
            isUpdate
                ? "检测到本机已安装 Antigravity Bot 连接器，将更新并重新接入工作台：\n" + server + "\n\n点击「确定」自动更新连接器并重启后台服务。"
                : "将当前 Windows 账户作为 Antigravity Bot 接入工作台：\n" + server + "\n\n点击「确定」自动安装并启用开机自启。",
            "Workspace Antigravity Connector",
            MessageBoxButtons.OKCancel,
            MessageBoxIcon.Information
        );
        if (confirm != DialogResult.OK)
        {
            return 0;
        }

        string scriptPath = Path.Combine(Path.GetTempPath(), "octop-antigravity-connect-" + Guid.NewGuid().ToString("N") + ".ps1");
        try
        {
            ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; // TLS 1.2
            using (var wc = new WebClient())
            {
                wc.Encoding = Encoding.UTF8;
                wc.DownloadFile(server.TrimEnd('/') + "/api/codex/antigravity-connect.ps1", scriptPath);
            }

            var psi = new ProcessStartInfo
            {
                FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
                Arguments = string.Format(
                    "-NoProfile -ExecutionPolicy Bypass -File \"{0}\" -Installer -SetupFile \"{1}\"",
                    scriptPath,
                    setupFile
                ),
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            };

            using (var proc = Process.Start(psi))
            {
                string stdout = proc.StandardOutput.ReadToEnd();
                string stderr = proc.StandardError.ReadToEnd();
                proc.WaitForExit();
                if (proc.ExitCode != 0)
                {
                    MessageBox.Show(
                        "安装未完成：\n" + (string.IsNullOrWhiteSpace(stderr) ? stdout : stderr),
                        "Workspace Antigravity Connector",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return proc.ExitCode;
                }
            }

            MessageBox.Show(
                isUpdate
                    ? "更新成功！Antigravity Bot 连接器已更新到最新版本并在后台重启。"
                    : "安装成功！Antigravity Bot 连接器已在后台运行并启用开机自启。",
                "Workspace Antigravity Connector",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                "安装失败：\n" + ex.Message,
                "Workspace Antigravity Connector",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 1;
        }
        finally
        {
            try { if (File.Exists(scriptPath)) File.Delete(scriptPath); } catch { }
        }
    }

    private static string ReadServerFromJson(string json)
    {
        Match m = Regex.Match(json, "\"server\"\\s*:\\s*\"([^\"]+)\"");
        if (!m.Success)
            throw new InvalidOperationException("Missing server URL in setup.json.");
        string url = m.Groups[1].Value;
        Uri uri;
        if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https"))
            throw new InvalidOperationException("Invalid server URL.");
        return url;
    }

    private static string ReadServerFromFooter(string path)
    {
        byte[] footer = new byte[FooterSize];
        using (var fs = File.OpenRead(path))
        {
            if (fs.Length < FooterSize)
                throw new InvalidOperationException("Installer file is too small.");
            fs.Seek(-FooterSize, SeekOrigin.End);
            if (fs.Read(footer, 0, FooterSize) != FooterSize)
                throw new InvalidOperationException("Failed to read installer footer.");
        }
        string text = Encoding.UTF8.GetString(footer).TrimEnd();
        int nl = text.IndexOf('\n');
        if (nl < 0 || text.Substring(0, nl) != MagicHeader)
            throw new InvalidOperationException("Missing setup footer header.");
        return ReadServerFromJson(text.Substring(nl + 1));
    }
}
