import { MoonIcon, SunIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

const system = window.matchMedia("(prefers-color-scheme: dark)");

export function ThemeSwitcher() {
  const root = document.documentElement;
  const [dark, setDark] = useState(() => root.classList.contains("dark"));

  useEffect(() => {
    const followSystem = () => {
      if (root.dataset.theme !== "system") return;
      root.classList.toggle("dark", system.matches);
      setDark(system.matches);
    };
    followSystem();
    system.addEventListener("change", followSystem);
    return () => system.removeEventListener("change", followSystem);
  }, [root]);

  const toggle = () => {
    const next = !dark;
    // Switching back to the system color restores automatic changes.
    const theme = next === system.matches ? "system" : next ? "dark" : "light";
    root.dataset.theme = theme;
    root.classList.toggle("dark", next);
    setDark(next);
    try {
      localStorage.setItem("diffcheck-theme", theme);
    } catch {
      // The toggle still works when storage is blocked.
    }
  };

  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  const Icon = dark ? SunIcon : MoonIcon;
  return (
    <Button variant="ghost" size="icon" className="text-muted-foreground hover:text-foreground" aria-label={label} title={label} onClick={toggle}>
      <Icon aria-hidden />
    </Button>
  );
}
