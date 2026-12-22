import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useEffect, useState } from "react";

const THEMES = { system: MonitorIcon, light: SunIcon, dark: MoonIcon };
type Theme = keyof typeof THEMES;

function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && Object.hasOwn(THEMES, value);
}

export function ThemeSwitcher() {
  const [theme, setTheme] = useState<Theme>(() => {
    const initial = document.documentElement.dataset.theme;
    return isTheme(initial) ? initial : "system";
  });

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.classList.toggle("dark", theme === "dark" || (theme === "system" && system.matches));
    };
    apply();
    if (theme === "system") {
      system.addEventListener("change", apply);
      return () => system.removeEventListener("change", apply);
    }
  }, [theme]);

  const selectTheme = (value: Theme) => {
    setTheme(value);
    try {
      localStorage.setItem("diffcheck-theme", value);
    } catch {
      // Keep the choice for this page when the browser blocks storage.
    }
  };

  const ThemeIcon = THEMES[theme];
  return (
    <label
      className="relative grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-within:outline-2 focus-within:outline-ring pointer-coarse:size-11"
      title={`Theme: ${theme}`}
    >
      <ThemeIcon className="size-4" aria-hidden />
      <select
        aria-label="Theme"
        className="absolute inset-0 size-full cursor-pointer bg-card text-base text-foreground opacity-0"
        value={theme}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (isTheme(value)) selectTheme(value);
        }}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
