// Every icon comes from here: Solar (Bold) by 480 Design, CC BY 4.0, via icons.data.ts; brand marks from Simple Icons.
import type { ComponentType, CSSProperties, SVGProps } from "react";
import { siDiscord, siFacebook, siGithub, siInstagram, siReddit, siTiktok, siTwitch, siX, siYoutube } from "simple-icons";
import { mdiMicrosoftWindows } from "@mdi/js";
import { ICONS, type IconKey } from "./icons.data";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "ref" | "fill" | "strokeWidth" | "color"> {
  size?: number | string;
  className?: string;
  style?: CSSProperties;
  /** "none" draws the outline style where one exists (an unsaved favourite, an unpinned game). */
  fill?: string;
  /** "regular", "light" or "thin" also ask for the outline style; anything else is filled. */
  weight?: "fill" | "regular" | "bold" | "duotone" | "light" | "thin";
  color?: string;
  mirrored?: boolean;
  /** Accepted for compatibility, the icons are solid. */
  strokeWidth?: number | string;
}
export type AppIcon = ComponentType<IconProps>;
/** Kept for older imports. */
export type LucideIcon = AppIcon;
export type Icon = AppIcon;

const OUTLINE: Partial<Record<IconKey, IconKey>> = {
  bell: "bellLine",
  bookmark: "bookmarkLine",
  heart: "heartLine",
  star: "starLine",
};

interface Body {
  body: string;
  w: number;
  h: number;
}

function Svg({ icon, size = 18, color, mirrored, style, ...rest }: Omit<IconProps, "fill" | "weight" | "strokeWidth"> & { icon: Body }) {
  const labelled = rest["aria-label"] != null || rest["aria-labelledby"] != null;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${icon.w} ${icon.h}`}
      width={size}
      height={size}
      fill="currentColor"
      focusable="false"
      aria-hidden={labelled ? undefined : true}
      style={color || mirrored ? { ...style, color, transform: mirrored ? "scaleX(-1)" : style?.transform } : style}
      {...rest}
      dangerouslySetInnerHTML={{ __html: icon.body }}
    />
  );
}

function solar(key: IconKey, name: string): AppIcon {
  const C = ({ fill, weight, strokeWidth: _s, ...rest }: IconProps) => {
    const line = fill === "none" || weight === "regular" || weight === "light" || weight === "thin" ? OUTLINE[key] : undefined;
    return <Svg icon={ICONS[line ?? key]} {...rest} />;
  };
  C.displayName = name;
  return C;
}

function custom(icon: Body, name: string): AppIcon {
  const C = ({ fill: _f, weight: _w, strokeWidth: _s, ...rest }: IconProps) => <Svg icon={icon} {...rest} />;
  C.displayName = name;
  return C;
}

const brand = (path: string, name: string) => custom({ body: `<path d="${path}"/>`, w: 24, h: 24 }, name);

/** Half a star for ratings: the outline with its left half filled. */
const STAR_HALF: Body = {
  w: ICONS.star.w,
  h: ICONS.star.h,
  body:
    `<defs><clipPath id="stellar-star-half"><rect width="${ICONS.star.w / 2}" height="${ICONS.star.h}"/></clipPath></defs>` +
    ICONS.starLine.body +
    `<g clip-path="url(#stellar-star-half)">${ICONS.star.body}</g>`,
};

// Navigation and places
export const House = solar("home", "House");
export const ShoppingBag = solar("shop", "ShoppingBag");
/** GTA VI: the V and I of the game's logo as one solid shape, corners softened like Solar's. */
export const GtaSix = custom(
  {
    w: 24,
    h: 24,
    body:
      '<g stroke="currentColor" stroke-width="1.3" stroke-linejoin="round">' +
      '<path d="M1.6 3.9 L6.6 3.9 L8.8 8.6 L11 3.9 L16 3.9 L8.8 19.9 Z"/>' +
      '<path d="M17.4 3.9 L22.4 3.9 L22.6 20.1 L17.2 20.1 Z"/>' +
      "</g>",
  },
  "GtaSix",
);
export const Library = solar("library", "Library");
export const ChartColumn = solar("chart", "ChartColumn");
export const Download = solar("download", "Download");
export const DownloadSimple = Download;
/** A newer version to get, of a build, a game or Stellar itself. */
export const Update = solar("update", "Update");
export const LifeBuoy = solar("question", "LifeBuoy");
export const Lifebuoy = LifeBuoy;
export const Settings = solar("settings", "Settings");
export const GearSix = Settings;
export const Layers = solar("layers", "Layers");
export const Activity = solar("pulse", "Activity");
export const Users = solar("users", "Users");
export const Planet = solar("planet", "Planet");
export const Cube = solar("box", "Cube");
export const Globe = solar("globe", "Globe");
export const Desktop = solar("monitor", "Desktop");
export const HardDrive = solar("ssd", "HardDrive");
export const Speedometer = solar("speedometer", "Speedometer");
export const Cpu = solar("cpu", "Cpu");
export const Memory = solar("memory", "Memory");
export const VideoMemory = solar("ssdSquare", "VideoMemory");
export const Terminal = solar("terminal", "Terminal");

export const ArrowsLeftRight = solar("transfer", "ArrowsLeftRight");
export const ChevronLeft = solar("chevronLeft", "ChevronLeft");
export const ChevronRight = solar("chevronRight", "ChevronRight");
export const ChevronDown = solar("chevronDown", "ChevronDown");
export const ChevronUp = solar("chevronUp", "ChevronUp");
export const CaretLeft = ChevronLeft;
export const CaretRight = ChevronRight;
export const CaretDown = ChevronDown;
export const ExternalLink = solar("external", "ExternalLink");
export const ArrowSquareOut = ExternalLink;
export const Export = solar("export", "Export");
export const UploadSimple = solar("upload", "UploadSimple");
export const RefreshCw = solar("refresh", "RefreshCw");
export const ArrowsClockwise = RefreshCw;
export const RotateCcw = solar("restart", "RotateCcw");
export const ArrowCounterClockwise = RotateCcw;
export const History = solar("history", "History");
export const TrendingDown = solar("graphDown", "TrendingDown");
export const TrendDown = TrendingDown;
export const TrendUp = solar("graphUp", "TrendUp");
export const ChartLineUp = TrendUp;
export const Merge = solar("gitMerge", "Merge");
export const Split = solar("gitFork", "Split");

// Actions
export const Check = solar("check", "Check");
export const CheckCheck = solar("checks", "CheckCheck");
export const CheckCircle2 = solar("checkCircle", "CheckCircle2");
export const CheckCircle = CheckCircle2;
export const X = solar("close", "X");
export const XCircle = solar("closeCircle", "XCircle");
export const Plus = solar("plus", "Plus");
export const Minus = solar("minus", "Minus");
export const WindowMaximise = solar("windowMaximise", "WindowMaximise");
export const WindowRestore = solar("windowRestore", "WindowRestore");
export const Search = solar("search", "Search");
export const MagnifyingGlass = Search;
export const Copy = solar("copy", "Copy");
export const Pencil = solar("pen", "Pencil");
export const Trash2 = solar("trash", "Trash2");
export const Trash = Trash2;
export const Archive = solar("archive", "Archive");
export const Broom = solar("broom", "Broom");
export const FloppyDisk = solar("diskette", "FloppyDisk");
export const ShareNetwork = solar("share", "ShareNetwork");
export const MoreHorizontal = solar("menuDots", "MoreHorizontal");
export const DotsThree = MoreHorizontal;
export const GripVertical = solar("menuDotsVertical", "GripVertical");
export const Eye = solar("eye", "Eye");
export const EyeOff = solar("eyeClosed", "EyeOff");

// Media
export const Play = solar("play", "Play");
export const Pause = solar("pause", "Pause");
export const Stop = solar("stop", "Stop");
export const Square = Stop;
export const SpeakerHigh = solar("volumeLoud", "SpeakerHigh");
export const SpeakerSlash = solar("volumeCross", "SpeakerSlash");
export const MusicNotes = solar("musicNotes", "MusicNotes");
export const ImagePlus = solar("gallery", "ImagePlus");
export const ImageIcon = solar("image", "ImageIcon");

// Status
export const Info = solar("info", "Info");
export const AlertTriangle = solar("danger", "AlertTriangle");
export const Warning = AlertTriangle;
export const ShieldCheck = solar("shieldCheck", "ShieldCheck");
export const Bell = solar("bell", "Bell");
export const BellOff = solar("bellOff", "BellOff");
export const Clock = solar("clock", "Clock");
export const Timer = solar("stopwatch", "Timer");
export const Lightning = solar("bolt", "Lightning");
export const Heart = solar("heart", "Heart");
export const Star = solar("star", "Star");
export const StarHalf = custom(STAR_HALF, "StarHalf");
export const Bookmark = solar("bookmark", "Bookmark");
export const BookmarkCheck = solar("bookmarkCheck", "BookmarkCheck");
export const Sparkles = solar("stars", "Sparkles");
export const ThumbsUp = solar("like", "ThumbsUp");
export const TuningSquare = solar("tuningSquare", "TuningSquare");
export const Trophy = solar("cup", "Trophy");
export const Target = solar("target", "Target");
export const Crosshair = solar("gps", "Crosshair");
export const Flag = solar("flag", "Flag");
export const FlagCheckered = solar("flagCheckered", "FlagCheckered");

// Things
export const Gamepad2 = solar("gamepad", "Gamepad2");
export const GameController = Gamepad2;
export const Tag = solar("tag", "Tag");
export const Wrench = solar("wrench", "Wrench");
export const Palette = solar("palette", "Palette");
export const Accessibility = solar("accessibility", "Accessibility");
export const FileText = solar("document", "FileText");
export const FileDown = solar("fileDownload", "FileDown");
export const ScrollText = solar("clipboardText", "ScrollText");
export const Folder = solar("folder", "Folder");
export const FolderOpen = solar("folderOpen", "FolderOpen");
export const FolderPlus = solar("folderAdd", "FolderPlus");
export const LayoutGrid = solar("grid", "LayoutGrid");
export const SquaresFour = LayoutGrid;
export const Grid3x3 = solar("grid3", "Grid3x3");
export const List = solar("list", "List");
export const Columns2 = solar("columns", "Columns2");
export const PanelLeftClose = solar("panelClose", "PanelLeftClose");
export const PanelLeftOpen = solar("panelOpen", "PanelLeftOpen");
export const Settings2 = solar("tuning", "Settings2");
export const SlidersHorizontal = Settings2;
export const CurrencyDollar = solar("dollar", "CurrencyDollar");
export const Moon = solar("moon", "Moon");
export const PersonSimpleRun = solar("running", "PersonSimpleRun");
export const Ghost = solar("ghost", "Ghost");
export const MaskHappy = solar("maskHappy", "MaskHappy");
export const Skull = solar("skull", "Skull");
export const Sword = solar("boxingGlove", "Sword");
export const PuzzlePiece = solar("puzzle", "PuzzlePiece");
export const Confetti = solar("confetti", "Confetti");

// Brands
export const DiscordLogo = brand(siDiscord.path, "DiscordLogo");
export const FacebookLogo = brand(siFacebook.path, "FacebookLogo");
export const GithubLogo = brand(siGithub.path, "GithubLogo");
export const InstagramLogo = brand(siInstagram.path, "InstagramLogo");
export const RedditLogo = brand(siReddit.path, "RedditLogo");
export const TiktokLogo = brand(siTiktok.path, "TiktokLogo");
export const TwitchLogo = brand(siTwitch.path, "TwitchLogo");
export const XLogo = brand(siX.path, "XLogo");
export const YoutubeLogo = brand(siYoutube.path, "YoutubeLogo");
export const WindowsLogo = brand(mdiMicrosoftWindows, "WindowsLogo");
