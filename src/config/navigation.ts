import { ArrowLeftRight, BookOpen, Boxes, FolderSearch, LayoutGrid, Map, Plug, Settings, Wallet } from "lucide-react";

export const PRIMARY_NAV = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/investigations", label: "Investigations", icon: FolderSearch },
  { href: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { href: "/wallets", label: "Wallets", icon: Wallet },
  { href: "/blocks", label: "Blocks", icon: Boxes },
  { href: "/integrations", label: "Integrations", icon: Plug },
] as const;

export const SECONDARY_NAV = [
  { href: "/roadmap", label: "Roadmap", icon: Map },
  { href: "/settings", label: "Settings", icon: Settings },
  { href: "/docs", label: "Docs & methodology", icon: BookOpen },
] as const;

/** Mobile bottom bar: the four core workflows. Everything else lives in "More". */
export const MOBILE_NAV = ["/", "/investigations", "/transactions", "/wallets"] as const;
