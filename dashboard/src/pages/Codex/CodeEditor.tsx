import { useEffect, useState } from "react";
import CodeMirror, { type Extension } from "@uiw/react-codemirror";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { useTheme } from "../../context/ThemeContext";

/** CodeMirror with the language picked from the file name (loaded lazily). */
export default function CodeEditor({
  path,
  value,
  readOnly,
  onChange,
}: {
  path: string;
  value: string;
  readOnly: boolean;
  onChange?: (value: string) => void;
}) {
  const { isDark } = useTheme();
  const [lang, setLang] = useState<Extension[]>([]);

  useEffect(() => {
    let cancelled = false;
    setLang([]);
    const name = path.split(/[\\/]/).pop() ?? path;
    const desc = LanguageDescription.matchFilename(languages, name);
    if (desc) {
      void desc.load().then((support) => {
        if (!cancelled) setLang([support]);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [path]);

  return (
    <CodeMirror
      value={value}
      height="100%"
      theme={isDark ? "dark" : "light"}
      extensions={lang}
      readOnly={readOnly}
      editable={!readOnly}
      onChange={onChange}
      basicSetup={{ foldGutter: true, highlightActiveLine: !readOnly }}
    />
  );
}
