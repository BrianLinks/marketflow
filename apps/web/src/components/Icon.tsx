const PATHS: Record<string, string> = {
  dashboard: "M4 4h7v9H4z M13 4h7v5h-7z M13 11h7v9h-7z M4 15h7v5H4z",
  orders: "M3 4h2l2.4 11h10.2l2-8H6.2 M9 20h.01 M17 20h.01",
  inventory: "M3 9l2-5h14l2 5 M3 9v11h18V9 M3 9h18 M9 13h6",
  products: "M3 12l9-9h8v8l-9 9-8-8z M15.5 8.5h.01",
  box: "M21 8l-9-5-9 5v8l9 5 9-5V8z M3 8l9 5 9-5 M12 13v8",
  alert: "M12 3l10 18H2L12 3z M12 10v5 M12 18h.01",
  dollar: "M12 3v18 M16 7.5c0-1.7-1.8-2.5-4-2.5s-4 .9-4 2.6c0 3.6 8 1.8 8 5.4 0 1.7-1.8 2.5-4 2.5s-4-.8-4-2.5",
  inbox: "M3 13l3-8h12l3 8v6H3v-6z M3 13h5l1.5 2.5h5L16 13h5",
  refresh: "M20 11a8 8 0 10-2.3 5.7 M20 4v7h-7",
  plus: "M12 5v14 M5 12h14",
  logout: "M9 4H5v16h4 M16 8l4 4-4 4 M20 12H9",
  chevronLeft: "M15 5l-7 7 7 7",
  chevronRight: "M9 5l7 7-7 7",
  chevronDown: "M6 9l6 6 6-6",
  download: "M12 4v12 M7 11l5 5 5-5 M5 20h14",
  mail: "M3 6h18v12H3z M3 7l9 6 9-6",
  arrow: "M5 12h14 M13 6l6 6-6 6",
  close: "M6 6l12 12 M18 6L6 18",
  check: "M5 12l5 5 9-10",
  user: "M12 12a4 4 0 100-8 4 4 0 000 8z M4 21a8 8 0 0116 0",
  users: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7z M2 20a7 7 0 0114 0 M16 4.5a3.5 3.5 0 010 6.5 M18 14.5a7 7 0 013 5.5",
  percent: "M19 5L5 19 M7.5 9a2 2 0 100-4 2 2 0 000 4z M16.5 19a2 2 0 100-4 2 2 0 000 4z",
  pause: "M9 5v14 M15 5v14",
  bell: "M6 9a6 6 0 0112 0c0 5 2 6 2 7H4c0-1 2-2 2-7 M10 19a2 2 0 004 0",
  history: "M3 12a9 9 0 109-9 M3 4v5h5 M12 7v5l3 2",
  edit: "M4 20h4l10-10-4-4L4 16v4z M13 7l4 4",
  trash: "M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13",
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
