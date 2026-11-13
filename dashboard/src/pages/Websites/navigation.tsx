import { Globe, Settings2 } from "lucide-react";
import type { WebsiteLink } from "../../api/modules/websites";
import type { NavSection } from "../../layouts/sidebarNav";
import { externalWebsiteTarget } from "./target";
import { openWebsiteWithSso } from "./useWebsiteSso";

export function websiteNavSections(
  links: WebsiteLink[],
  admin: boolean,
): NavSection[] {
  const items = links.map((site) => ({
    key: `website-${site.website_id}`,
    path: `/websites/${site.website_id}`,
    label: site.name,
    labelKey: "websites.title",
    icon: <Globe size={16} strokeWidth={1.8} />,
  }));
  if (admin)
    items.push({
      key: "admin-websites",
      path: "/admin/websites",
      label: "",
      labelKey: "websites.manage",
      icon: <Settings2 size={16} strokeWidth={1.8} />,
    });
  return items.length
    ? [{ id: "websites", groupKey: "websites.title", items }]
    : [];
}

/**
 * URL to open in a new tab straight from the menu, or null to show the in-app view.
 * Sites using Octop SSO stay in-app: the view page brokers the login handshake.
 */
export function websiteDirectUrl(
  site: WebsiteLink,
  dashboardOrigin: string,
): string | null {
  if (site.auth_mode === "octop") return null;
  const target = externalWebsiteTarget(site.url, dashboardOrigin);
  if (!target) return null;
  const mixedContent =
    new URL(dashboardOrigin).protocol === "https:" &&
    target.protocol === "http:";
  return site.open_mode === "new_tab" || mixedContent ? target.href : null;
}

/** Handle a menu click for a website; returns false to fall back to the in-app view. */
export function openWebsiteFromMenu(site: WebsiteLink): boolean {
  if (site.auth_mode === "octop")
    return site.open_mode === "new_tab" && openWebsiteWithSso(site);
  const direct = websiteDirectUrl(site, window.location.origin);
  if (!direct) return false;
  window.open(direct, "_blank", "noopener,noreferrer");
  return true;
}
