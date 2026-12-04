/**
 * The app's icon set ??one file, so the library behind every call site is a
 * single decision.
 *
 * Call sites keep the names they used with lucide-react (`PlayIcon`, `X`, ?? so
 * replacing the set never touches them. The glyphs come from Hugeicons (free
 * "stroke rounded", MIT), which upstream #195 also switched to; the mapping in
 * this file is ours: plain Arrow* icons are Hugeicons' chevrons, so the real
 * arrows (02) are used instead, and Eject has no Hugeicons twin (drawn below).
 *
 * Sizes come from `className` the way the rest of the UI sets them; `size` and
 * `strokeWidth` work as they did with lucide.
 */
import { forwardRef, type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  AArrowDownIcon as HugeAArrowDownIcon,
  AArrowUpIcon as HugeAArrowUpIcon,
  ActivityIcon as HugeActivityIcon,
  AlertTriangle as HugeAlertTriangle,
  ArrowDown02Icon as HugeArrowDown02Icon,
  ArrowExpandDiagonal01Icon as HugeArrowExpandDiagonal01Icon,
  ArrowLeft02Icon as HugeArrowLeft02Icon,
  ArrowLeftRightIcon as HugeArrowLeftRightIcon,
  ArrowRight02Icon as HugeArrowRight02Icon,
  ArrowUp02Icon as HugeArrowUp02Icon,
  ArrowUpRightIcon as HugeArrowUpRightIcon,
  AudioLinesIcon as HugeAudioLinesIcon,
  AudioWaveformIcon as HugeAudioWaveformIcon,
  BanIcon as HugeBanIcon,
  BookOpenIcon as HugeBookOpenIcon,
  BotIcon as HugeBotIcon,
  BriefcaseIcon as HugeBriefcaseIcon,
  ChartNoAxesGanttIcon as HugeChartNoAxesGanttIcon,
  CheckIcon as HugeCheckIcon,
  CheckmarkCircle02Icon as HugeCheckmarkCircle02Icon,
  ChevronDownIcon as HugeChevronDownIcon,
  ChevronLeftIcon as HugeChevronLeftIcon,
  ChevronRightIcon as HugeChevronRightIcon,
  ChevronUpIcon as HugeChevronUpIcon,
  CircleCheckIcon as HugeCircleCheckIcon,
  CircleIcon as HugeCircleIcon,
  CircleSlashIcon as HugeCircleSlashIcon,
  ClapperboardIcon as HugeClapperboardIcon,
  ClipboardCopyIcon as HugeClipboardCopyIcon,
  ClipboardPasteIcon as HugeClipboardPasteIcon,
  ClockIcon as HugeClockIcon,
  CloudIcon as HugeCloudIcon,
  Columns3 as HugeColumns3,
  CopyIcon as HugeCopyIcon,
  CornerLeftUpIcon as HugeCornerLeftUpIcon,
  CpuIcon as HugeCpuIcon,
  DicesIcon as HugeDicesIcon,
  Disc3Icon as HugeDisc3Icon,
  DiscIcon as HugeDiscIcon,
  DownloadIcon as HugeDownloadIcon,
  EarIcon as HugeEarIcon,
  EllipsisIcon as HugeEllipsisIcon,
  EraserIcon as HugeEraserIcon,
  ExpandIcon as HugeExpandIcon,
  ExternalLinkIcon as HugeExternalLinkIcon,
  EyeOffIcon as HugeEyeOffIcon,
  FileAudioIcon as HugeFileAudioIcon,
  FileCodeIcon as HugeFileCodeIcon,
  FileMusicIcon as HugeFileMusicIcon,
  FileTextIcon as HugeFileTextIcon,
  FilmIcon as HugeFilmIcon,
  FlameIcon as HugeFlameIcon,
  FlaskConicalIcon as HugeFlaskConicalIcon,
  FolderIcon as HugeFolderIcon,
  FolderInputIcon as HugeFolderInputIcon,
  FolderMinusIcon as HugeFolderMinusIcon,
  FolderOpenIcon as HugeFolderOpenIcon,
  FolderPlusIcon as HugeFolderPlusIcon,
  Gamepad2 as HugeGamepad2,
  GaugeIcon as HugeGaugeIcon,
  Grid3x3Icon as HugeGrid3x3Icon,
  GripVerticalIcon as HugeGripVerticalIcon,
  GuitarIcon as HugeGuitarIcon,
  HardDriveIcon as HugeHardDriveIcon,
  HelpCircleIcon as HugeHelpCircleIcon,
  HistoryIcon as HugeHistoryIcon,
  HomeIcon as HugeHomeIcon,
  HouseIcon as HugeHouseIcon,
  ImageIcon as HugeImageIcon,
  ImagePlusIcon as HugeImagePlusIcon,
  InfoIcon as HugeInfoIcon,
  KeyRoundIcon as HugeKeyRoundIcon,
  KeyboardIcon as HugeKeyboardIcon,
  LayersIcon as HugeLayersIcon,
  LayoutDashboardIcon as HugeLayoutDashboardIcon,
  LayoutGridIcon as HugeLayoutGridIcon,
  LibraryBigIcon as HugeLibraryBigIcon,
  LibraryIcon as HugeLibraryIcon,
  Link02Icon as HugeLink02Icon,
  Link03Icon as HugeLink03Icon,
  ListEndIcon as HugeListEndIcon,
  ListIcon as HugeListIcon,
  ListMusicIcon as HugeListMusicIcon,
  LoaderCircleIcon as HugeLoaderCircleIcon,
  LockIcon as HugeLockIcon,
  LockOpenIcon as HugeLockOpenIcon,
  MagnetIcon as HugeMagnetIcon,
  MaximizeIcon as HugeMaximizeIcon,
  MenuIcon as HugeMenuIcon,
  MessageSquareIcon as HugeMessageSquareIcon,
  MessageSquareTextIcon as HugeMessageSquareTextIcon,
  MessagesSquareIcon as HugeMessagesSquareIcon,
  MicIcon as HugeMicIcon,
  MicOffIcon as HugeMicOffIcon,
  MicVocalIcon as HugeMicVocalIcon,
  MinusIcon as HugeMinusIcon,
  MonitorIcon as HugeMonitorIcon,
  MoonIcon as HugeMoonIcon,
  MoreHorizontalIcon as HugeMoreHorizontalIcon,
  MusicIcon as HugeMusicIcon,
  OctagonXIcon as HugeOctagonXIcon,
  PaintbrushIcon as HugePaintbrushIcon,
  PanelLeftCloseIcon as HugePanelLeftCloseIcon,
  PanelLeftIcon as HugePanelLeftIcon,
  PanelRightOpenIcon as HugePanelRightOpenIcon,
  PauseIcon as HugePauseIcon,
  PencilIcon as HugePencilIcon,
  PencilLineIcon as HugePencilLineIcon,
  PhoneIcon as HugePhoneIcon,
  PhoneOffIcon as HugePhoneOffIcon,
  Piano as HugePiano,
  PlayIcon as HugePlayIcon,
  PlugIcon as HugePlugIcon,
  PlugZapIcon as HugePlugZapIcon,
  PlusIcon as HugePlusIcon,
  PowerIcon as HugePowerIcon,
  PuzzleIcon as HugePuzzleIcon,
  RadioIcon as HugeRadioIcon,
  Redo2 as HugeRedo2,
  RefreshCwIcon as HugeRefreshCwIcon,
  Repeat1 as HugeRepeat1,
  RepeatIcon as HugeRepeatIcon,
  RotateCcwIcon as HugeRotateCcwIcon,
  RotateCwIcon as HugeRotateCwIcon,
  ScaleIcon as HugeScaleIcon,
  ScissorsIcon as HugeScissorsIcon,
  ScrollTextIcon as HugeScrollTextIcon,
  SearchIcon as HugeSearchIcon,
  SendIcon as HugeSendIcon,
  SettingsIcon as HugeSettingsIcon,
  SkipBackIcon as HugeSkipBackIcon,
  SkipForwardIcon as HugeSkipForwardIcon,
  SlidersHorizontalIcon as HugeSlidersHorizontalIcon,
  SparklesIcon as HugeSparklesIcon,
  SquareArrowOutUpRightIcon as HugeSquareArrowOutUpRightIcon,
  SquareIcon as HugeSquareIcon,
  StarIcon as HugeStarIcon,
  StethoscopeIcon as HugeStethoscopeIcon,
  SunIcon as HugeSunIcon,
  TagIcon as HugeTagIcon,
  TerminalIcon as HugeTerminalIcon,
  Trash2 as HugeTrash2,
  TrashIcon as HugeTrashIcon,
  TriangleAlertIcon as HugeTriangleAlertIcon,
  Undo2 as HugeUndo2,
  UnlinkIcon as HugeUnlinkIcon,
  UploadIcon as HugeUploadIcon,
  UserRoundIcon as HugeUserRoundIcon,
  UsersIcon as HugeUsersIcon,
  UsersRoundIcon as HugeUsersRoundIcon,
  Volume2 as HugeVolume2,
  VolumeXIcon as HugeVolumeXIcon,
  WandSparklesIcon as HugeWandSparklesIcon,
  WifiOffIcon as HugeWifiOffIcon,
  WindIcon as HugeWindIcon,
  WrenchIcon as HugeWrenchIcon,
  XCircle as HugeXCircle,
  XIcon as HugeXIcon,
  ZapIcon as HugeZapIcon,
  ZoomInIcon as HugeZoomInIcon,
  ZoomOutIcon as HugeZoomOutIcon,
} from "@hugeicons/core-free-icons";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  size?: string | number;
  strokeWidth?: string | number;
  /** Keep the stroke the same thickness on screen whatever the icon's size. */
  absoluteStrokeWidth?: boolean;
}

/** The shape of every icon here; named for the call sites that predate the switch. */
export type LucideIcon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>;

function make(icon: IconSvgElement, name: string): LucideIcon {
  const Icon = forwardRef<SVGSVGElement, IconProps>(({ strokeWidth, ...props }, ref) => (
    <HugeiconsIcon
      ref={ref}
      icon={icon}
      aria-hidden="true"
      // Left unset, each glyph keeps the 1.5 the set was drawn at.
      strokeWidth={strokeWidth === undefined ? undefined : Number(strokeWidth)}
      {...props}
    />
  ));
  Icon.displayName = name;
  return Icon;
}

/** Eject (unload a model): Hugeicons' free set has no eject glyph, so draw it here. */
const EjectGlyph = forwardRef<SVGSVGElement, IconProps>(
  ({ size = 24, strokeWidth = 1.5, ...props }, ref) => (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={Number(strokeWidth)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12 5.5 18 13.5H6z" />
      <path d="M7 17h10" />
    </svg>
  ),
);
EjectGlyph.displayName = "Eject";

export const AArrowDown = make(HugeAArrowDownIcon, "AArrowDown");
export const AArrowUp = make(HugeAArrowUpIcon, "AArrowUp");
export const ActivityIcon = make(HugeActivityIcon, "Activity");
export const AlertTriangleIcon = make(HugeAlertTriangle, "AlertTriangle");
export const ArrowDownIcon = make(HugeArrowDown02Icon, "ArrowDown02");
export const ArrowLeft = make(HugeArrowLeft02Icon, "ArrowLeft02");
export const ArrowLeftIcon = make(HugeArrowLeft02Icon, "ArrowLeft02");
export const ArrowLeftRightIcon = make(HugeArrowLeftRightIcon, "ArrowLeftRight");
export const ArrowRightIcon = make(HugeArrowRight02Icon, "ArrowRight02");
export const ArrowUpIcon = make(HugeArrowUp02Icon, "ArrowUp02");
export const ArrowUpRightIcon = make(HugeArrowUpRightIcon, "ArrowUpRight");
export const AudioLinesIcon = make(HugeAudioLinesIcon, "AudioLines");
export const AudioWaveformIcon = make(HugeAudioWaveformIcon, "AudioWaveform");
export const BanIcon = make(HugeBanIcon, "Ban");
export const BookOpenIcon = make(HugeBookOpenIcon, "BookOpen");
export const BotIcon = make(HugeBotIcon, "Bot");
export const BriefcaseIcon = make(HugeBriefcaseIcon, "Briefcase");
export const ChartNoAxesGanttIcon = make(HugeChartNoAxesGanttIcon, "ChartNoAxesGantt");
export const CheckCircle2Icon = make(HugeCheckmarkCircle02Icon, "CheckmarkCircle02");
export const CheckIcon = make(HugeCheckIcon, "Check");
export const ChevronDownIcon = make(HugeChevronDownIcon, "ChevronDown");
export const ChevronLeftIcon = make(HugeChevronLeftIcon, "ChevronLeft");
export const ChevronRightIcon = make(HugeChevronRightIcon, "ChevronRight");
export const ChevronUpIcon = make(HugeChevronUpIcon, "ChevronUp");
export const CircleCheckIcon = make(HugeCircleCheckIcon, "CircleCheck");
export const CircleHelpIcon = make(HugeHelpCircleIcon, "HelpCircle");
export const CircleIcon = make(HugeCircleIcon, "Circle");
export const CircleSlashIcon = make(HugeCircleSlashIcon, "CircleSlash");
export const ClapperboardIcon = make(HugeClapperboardIcon, "Clapperboard");
export const ClipboardCopyIcon = make(HugeClipboardCopyIcon, "ClipboardCopy");
export const ClipboardPasteIcon = make(HugeClipboardPasteIcon, "ClipboardPaste");
export const ClockIcon = make(HugeClockIcon, "Clock");
export const CloudIcon = make(HugeCloudIcon, "Cloud");
export const Columns3Icon = make(HugeColumns3, "Columns3");
export const CopyIcon = make(HugeCopyIcon, "Copy");
export const CornerLeftUpIcon = make(HugeCornerLeftUpIcon, "CornerLeftUp");
export const CpuIcon = make(HugeCpuIcon, "Cpu");
export const DicesIcon = make(HugeDicesIcon, "Dices");
export const Disc3Icon = make(HugeDisc3Icon, "Disc3");
export const DiscIcon = make(HugeDiscIcon, "Disc");
export const DownloadIcon = make(HugeDownloadIcon, "Download");
export const EarIcon = make(HugeEarIcon, "Ear");
export const EjectIcon = EjectGlyph;
export const EllipsisIcon = make(HugeEllipsisIcon, "Ellipsis");
export const EraserIcon = make(HugeEraserIcon, "Eraser");
export const ExpandIcon = make(HugeExpandIcon, "Expand");
export const ExternalLinkIcon = make(HugeExternalLinkIcon, "ExternalLink");
export const EyeOffIcon = make(HugeEyeOffIcon, "EyeOff");
export const FileAudioIcon = make(HugeFileAudioIcon, "FileAudio");
export const FileJsonIcon = make(HugeFileCodeIcon, "FileCode");
export const FileMusicIcon = make(HugeFileMusicIcon, "FileMusic");
export const FileTextIcon = make(HugeFileTextIcon, "FileText");
export const FilmIcon = make(HugeFilmIcon, "Film");
export const FlameIcon = make(HugeFlameIcon, "Flame");
export const FlaskConicalIcon = make(HugeFlaskConicalIcon, "FlaskConical");
export const FolderIcon = make(HugeFolderIcon, "Folder");
export const FolderInputIcon = make(HugeFolderInputIcon, "FolderInput");
export const FolderMinusIcon = make(HugeFolderMinusIcon, "FolderMinus");
export const FolderOpenIcon = make(HugeFolderOpenIcon, "FolderOpen");
export const FolderPlusIcon = make(HugeFolderPlusIcon, "FolderPlus");
export const Gamepad2Icon = make(HugeGamepad2, "Gamepad2");
export const GaugeIcon = make(HugeGaugeIcon, "Gauge");
export const Grid3x3Icon = make(HugeGrid3x3Icon, "Grid3x3");
export const GripVerticalIcon = make(HugeGripVerticalIcon, "GripVertical");
export const GuitarIcon = make(HugeGuitarIcon, "Guitar");
export const HardDriveIcon = make(HugeHardDriveIcon, "HardDrive");
export const HelpCircleIcon = make(HugeHelpCircleIcon, "HelpCircle");
export const HistoryIcon = make(HugeHistoryIcon, "History");
export const HomeIcon = make(HugeHomeIcon, "Home");
export const HouseIcon = make(HugeHouseIcon, "House");
export const ImageIcon = make(HugeImageIcon, "Image");
export const ImagePlus = make(HugeImagePlusIcon, "ImagePlus");
export const InfoIcon = make(HugeInfoIcon, "Info");
export const Keyboard = make(HugeKeyboardIcon, "Keyboard");
export const KeyboardIcon = make(HugeKeyboardIcon, "Keyboard");
export const KeyRoundIcon = make(HugeKeyRoundIcon, "KeyRound");
export const LayersIcon = make(HugeLayersIcon, "Layers");
export const LayoutDashboardIcon = make(HugeLayoutDashboardIcon, "LayoutDashboard");
export const LayoutGridIcon = make(HugeLayoutGridIcon, "LayoutGrid");
export const LibraryBigIcon = make(HugeLibraryBigIcon, "LibraryBig");
export const LibraryIcon = make(HugeLibraryIcon, "Library");
export const Link2Icon = make(HugeLink03Icon, "Link03");
export const LinkIcon = make(HugeLink02Icon, "Link02");
export const ListEndIcon = make(HugeListEndIcon, "ListEnd");
export const ListIcon = make(HugeListIcon, "List");
export const ListMusicIcon = make(HugeListMusicIcon, "ListMusic");
export const Loader2 = make(HugeLoaderCircleIcon, "LoaderCircle");
export const Loader2Icon = make(HugeLoaderCircleIcon, "LoaderCircle");
export const LoaderCircleIcon = make(HugeLoaderCircleIcon, "LoaderCircle");
export const LockIcon = make(HugeLockIcon, "Lock");
export const LockOpenIcon = make(HugeLockOpenIcon, "LockOpen");
export const MagnetIcon = make(HugeMagnetIcon, "Magnet");
export const Maximize2Icon = make(HugeArrowExpandDiagonal01Icon, "ArrowExpandDiagonal01");
export const MaximizeIcon = make(HugeMaximizeIcon, "Maximize");
export const MenuIcon = make(HugeMenuIcon, "Menu");
export const MessageSquareIcon = make(HugeMessageSquareIcon, "MessageSquare");
export const MessageSquareTextIcon = make(HugeMessageSquareTextIcon, "MessageSquareText");
export const MessagesSquareIcon = make(HugeMessagesSquareIcon, "MessagesSquare");
export const Mic = make(HugeMicIcon, "Mic");
export const MicIcon = make(HugeMicIcon, "Mic");
export const MicOff = make(HugeMicOffIcon, "MicOff");
export const MicVocalIcon = make(HugeMicVocalIcon, "MicVocal");
export const MinusIcon = make(HugeMinusIcon, "Minus");
export const MonitorIcon = make(HugeMonitorIcon, "Monitor");
export const MoonIcon = make(HugeMoonIcon, "Moon");
export const MoreHorizontalIcon = make(HugeMoreHorizontalIcon, "MoreHorizontal");
export const MusicIcon = make(HugeMusicIcon, "Music");
export const OctagonXIcon = make(HugeOctagonXIcon, "OctagonX");
export const PaintbrushIcon = make(HugePaintbrushIcon, "Paintbrush");
export const PanelLeftCloseIcon = make(HugePanelLeftCloseIcon, "PanelLeftClose");
export const PanelLeftIcon = make(HugePanelLeftIcon, "PanelLeft");
export const PanelRightOpenIcon = make(HugePanelRightOpenIcon, "PanelRightOpen");
export const PauseIcon = make(HugePauseIcon, "Pause");
export const Pencil = make(HugePencilIcon, "Pencil");
export const PencilIcon = make(HugePencilIcon, "Pencil");
export const PencilLineIcon = make(HugePencilLineIcon, "PencilLine");
export const Phone = make(HugePhoneIcon, "Phone");
export const PhoneOff = make(HugePhoneOffIcon, "PhoneOff");
export const PianoIcon = make(HugePiano, "Piano");
export const PlayIcon = make(HugePlayIcon, "Play");
export const PlugIcon = make(HugePlugIcon, "Plug");
export const PlugZapIcon = make(HugePlugZapIcon, "PlugZap");
export const Plus = make(HugePlusIcon, "Plus");
export const PlusIcon = make(HugePlusIcon, "Plus");
export const PowerIcon = make(HugePowerIcon, "Power");
export const PuzzleIcon = make(HugePuzzleIcon, "Puzzle");
export const RadioIcon = make(HugeRadioIcon, "Radio");
export const Redo2Icon = make(HugeRedo2, "Redo2");
export const RefreshCwIcon = make(HugeRefreshCwIcon, "RefreshCw");
export const Repeat1Icon = make(HugeRepeat1, "Repeat1");
export const RepeatIcon = make(HugeRepeatIcon, "Repeat");
export const RotateCcw = make(HugeRotateCcwIcon, "RotateCcw");
export const RotateCcwIcon = make(HugeRotateCcwIcon, "RotateCcw");
export const RotateCwIcon = make(HugeRotateCwIcon, "RotateCw");
export const ScaleIcon = make(HugeScaleIcon, "Scale");
export const ScissorsIcon = make(HugeScissorsIcon, "Scissors");
export const ScrollTextIcon = make(HugeScrollTextIcon, "ScrollText");
export const SearchIcon = make(HugeSearchIcon, "Search");
export const SendIcon = make(HugeSendIcon, "Send");
export const SettingsIcon = make(HugeSettingsIcon, "Settings");
export const SkipBackIcon = make(HugeSkipBackIcon, "SkipBack");
export const SkipForwardIcon = make(HugeSkipForwardIcon, "SkipForward");
export const SlidersHorizontalIcon = make(HugeSlidersHorizontalIcon, "SlidersHorizontal");
export const Sparkles = make(HugeSparklesIcon, "Sparkles");
export const SparklesIcon = make(HugeSparklesIcon, "Sparkles");
export const SquareArrowOutUpRightIcon = make(HugeSquareArrowOutUpRightIcon, "SquareArrowOutUpRight");
export const SquareIcon = make(HugeSquareIcon, "Square");
export const StarIcon = make(HugeStarIcon, "Star");
export const StethoscopeIcon = make(HugeStethoscopeIcon, "Stethoscope");
export const SunIcon = make(HugeSunIcon, "Sun");
export const TagIcon = make(HugeTagIcon, "Tag");
export const TerminalIcon = make(HugeTerminalIcon, "Terminal");
export const Trash2 = make(HugeTrash2, "Trash2");
export const Trash2Icon = make(HugeTrash2, "Trash2");
export const TrashIcon = make(HugeTrashIcon, "Trash");
export const TriangleAlertIcon = make(HugeTriangleAlertIcon, "TriangleAlert");
export const Undo2Icon = make(HugeUndo2, "Undo2");
export const UnlinkIcon = make(HugeUnlinkIcon, "Unlink");
export const UploadIcon = make(HugeUploadIcon, "Upload");
export const UserRoundIcon = make(HugeUserRoundIcon, "UserRound");
export const Users = make(HugeUsersIcon, "Users");
export const UsersRoundIcon = make(HugeUsersRoundIcon, "UsersRound");
export const Volume2Icon = make(HugeVolume2, "Volume2");
export const VolumeXIcon = make(HugeVolumeXIcon, "VolumeX");
export const Wand2 = make(HugeWandSparklesIcon, "WandSparkles");
export const WandSparklesIcon = make(HugeWandSparklesIcon, "WandSparkles");
export const WifiOffIcon = make(HugeWifiOffIcon, "WifiOff");
export const WindIcon = make(HugeWindIcon, "Wind");
export const WrenchIcon = make(HugeWrenchIcon, "Wrench");
export const X = make(HugeXIcon, "X");
export const XCircleIcon = make(HugeXCircle, "XCircle");
export const XIcon = make(HugeXIcon, "X");
export const ZapIcon = make(HugeZapIcon, "Zap");
export const ZoomInIcon = make(HugeZoomInIcon, "ZoomIn");
export const ZoomOutIcon = make(HugeZoomOutIcon, "ZoomOut");
