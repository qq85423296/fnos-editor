import type { SVGProps } from 'react';

export type IconName =
  | 'code' | 'folder' | 'file' | 'chevron' | 'plus' | 'refresh' | 'search' | 'settings'
  | 'sun' | 'moon' | 'cloud' | 'cloudOff' | 'x' | 'save' | 'menu' | 'more' | 'lock'
  | 'alert' | 'info' | 'check' | 'clock' | 'compare' | 'columns' | 'wrap' | 'download'
  | 'shield' | 'home' | 'command' | 'replace' | 'arrowUp' | 'arrowDown' | 'external'
  | 'trash' | 'copy' | 'eye' | 'eyeOff' | 'filePlus' | 'folderPlus' | 'fileSearch' | 'keyboard' | 'arrowLeft' | 'pin' | 'undo' | 'redo' | 'edit';

interface IconProps extends SVGProps<SVGSVGElement> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 18, ...props }: IconProps) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
  };
  const paths: Record<IconName, React.ReactNode> = {
    code: <><path d="m8 7-5 5 5 5"/><path d="m16 7 5 5-5 5"/><path d="m14 4-4 16"/></>,
    folder: <path d="M3 7.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7l-2-3H5a2 2 0 0 0-2 2Z"/>,
    file: <><path d="M6 2h8l4 4v16H6z"/><path d="M14 2v5h5"/><path d="M9 12h6M9 16h4"/></>,
    chevron: <path d="m9 6 6 6-6 6"/>,
    plus: <path d="M12 5v14M5 12h14"/>,
    refresh: <><path d="M20 6v5h-5"/><path d="M19 11a7.5 7.5 0 1 0 .2 4"/></>,
    search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H3v-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7l2.8-2.8.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V3h4v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/></>,
    sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></>,
    moon: <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2Z"/>,
    cloud: <path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 8.5 4.8 4.8 0 0 0 7 18Z"/>,
    cloudOff: <><path d="m3 3 18 18"/><path d="M7 18h10a4 4 0 0 0 2.2-7.3M17.5 10A6 6 0 0 0 6.4 7.2M6 8.5A4.8 4.8 0 0 0 7 18"/></>,
    x: <path d="m6 6 12 12M18 6 6 18"/>,
    save: <><path d="M4 3h13l3 3v15H4z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/></>,
    menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
    more: <><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/></>,
    alert: <><path d="M10.3 3.6 2.4 18a2 2 0 0 0 1.8 3h15.6a2 2 0 0 0 1.8-3L13.7 3.6a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></>,
    info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    compare: <><path d="M8 3v18M16 3v18M4 7l4-4 4 4M12 17l4 4 4-4"/><path d="M4 7h8M12 17h8"/></>,
    columns: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/></>,
    wrap: <><path d="M4 6h16M4 12h10a4 4 0 0 1 0 8h-2"/><path d="m14 16-2 2 2 2M4 18h4"/></>,
    download: <><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 19v2h16v-2"/></>,
    shield: <><path d="M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6z"/><path d="m8.5 12 2.2 2.2 4.8-5"/></>,
    home: <><path d="m3 11 9-8 9 8"/><path d="M5 10v11h14V10M9 21v-7h6v7"/></>,
    command: <><path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3Z"/></>,
    replace: <><path d="M4 7h13l-3-3M20 17H7l3 3"/><path d="m17 4 3 3-3 3M7 14l-3 3 3 3"/></>,
    arrowUp: <path d="m6 15 6-6 6 6"/>,
    arrowDown: <path d="m6 9 6 6 6-6"/>,
    external: <><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 13v7H4V6h7"/></>,
    trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/></>,
    copy: <><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H4v13h4"/></>,
    eye: <><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></>,
    eyeOff: <><path d="m3 3 18 18"/><path d="M10.6 6.2A10.6 10.6 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.1 3.5M6.2 6.2C3.4 8.2 2 12 2 12s3.5 6 10 6a10 10 0 0 0 4.2-.9M9.9 9.9a3 3 0 0 0 4.2 4.2"/></>,
    filePlus: <><path d="M6 2h8l4 4v16H6z"/><path d="M14 2v5h5M12 11v6M9 14h6"/></>,
    folderPlus: <><path d="M3 7.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7l-2-3H5a2 2 0 0 0-2 2Z"/><path d="M12 10v6M9 13h6"/></>,
    fileSearch: <><path d="M6 2h8l4 4v7"/><path d="M14 2v5h5"/><circle cx="13" cy="15" r="4"/><path d="m16 18 4 4"/></>,
    undo: <><path d="m9 7-5 5 5 5"/><path d="M4 12h9a7 7 0 0 1 7 7"/></>,
    redo: <><path d="m15 7 5 5-5 5"/><path d="M20 12h-9a7 7 0 0 0-7 7"/></>,
    edit: <><path d="m4 16 12-12 4 4-12 12-5 1Z"/><path d="m14 6 4 4"/></>,
    pin: <><path d="M8 3h8l-1 6 3 3-4 1-2 8-2-8-4-1 3-3Z"/></>,
    keyboard: <><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M7 16h10"/></>,
    arrowLeft: <path d="m15 18-6-6 6-6"/>,
  };
  return <svg {...common} {...props}>{paths[name]}</svg>;
}

export function FileTypeIcon({ language, size = 17 }: { language: string; size?: number }) {
  if (language === 'markdown') return <span className="file-type file-type-md" style={{ width: size, height: size }}>M</span>;
  if (language === 'yaml') return <span className="file-type file-type-yaml" style={{ width: size, height: size }}>Y</span>;
  if (language === 'json') return <span className="file-type file-type-json" style={{ width: size, height: size }}>{'{}'}</span>;
  if (language === 'nginx') return <span className="file-type file-type-nginx" style={{ width: size, height: size }}>N</span>;
  if (language === 'log') return <span className="file-type file-type-log" style={{ width: size, height: size }}>L</span>;
  return <Icon name="file" size={size} />;
}
