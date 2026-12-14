// SPDX-License-Identifier: AGPL-3.0-only
//
// DS-PRIM-17, the icon (MP-1-2).
//
// The mockup draws Flaticon's regular-rounded icon font. That set is not
// shipped: its free licence cannot pass to the people this product is given
// to (TICKET-PLAN R52). Lucide (ISC) replaces it, chosen because its glyphs are
// stroked with round caps and joins, the nearest open set to the regular
// rounded style. The keys below are the mockup's glyph names without their
// icon-font prefix, so a catalogue entry that names a glyph finds it here, and
// the list is exactly the glyphs the mockup draws, plus the controls added
// since (the timer, menu, rich text, task and task menu glyphs).
//
// Every glyph inherits `currentColor`. An icon with no `label` is decoration
// and is hidden from assistive technology; one with a label is an image with
// that name.

import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  AppWindow,
  Archive,
  ArrowLeftRight,
  ArrowRight,
  Bell,
  Briefcase,
  Calendar,
  ChartColumn,
  ChartNoAxesColumnIncreasing,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDown,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUp,
  ChevronUp,
  Clock,
  Code,
  Coins,
  Copy,
  createLucideIcon,
  Download,
  Eye,
  Ellipsis,
  FilePen,
  FileText,
  Folder,
  FolderOpen,
  Funnel,
  Globe,
  HandHeart,
  Handshake,
  Headphones,
  House,
  Image,
  LayoutDashboard,
  LayoutGrid,
  Link,
  List,
  ListOrdered,
  ListChecks,
  Lock,
  Mail,
  MapPin,
  Megaphone,
  MessageSquare,
  MessagesSquare,
  MoveHorizontal,
  Package,
  Palette,
  Pencil,
  Play,
  Plug,
  Plus,
  Quote,
  RefreshCw,
  Reply,
  RotateCcw,
  RotateCw,
  Search,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquareCheckBig,
  SquareArrowOutUpRight,
  SquarePen,
  Star,
  Target,
  ThumbsUp,
  Trash2,
  Undo2,
  User,
  Users,
  Video,
  X,
  Zap,
} from 'lucide-react';
import type { ReactElement } from 'react';

/**
 * The full task page (50bf, Nathan's pick 14 Dec 2026: a window with ticks).
 * Drawn on the licensed set's own grid and stroke through its renderer; the
 * check-list stays the quick side-panel task and the briefcase all tasks.
 */
const TaskPage = createLucideIcon('task-page', [
  ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2', key: 'frame' }],
  ['path', { d: 'M3 8h18', key: 'bar' }],
  ['path', { d: 'm7.5 13 1.3 1.3 2.4-2.4', key: 'tick' }],
  ['path', { d: 'M13.5 13H17', key: 'line' }],
  ['path', { d: 'M7.5 17.5h9.5', key: 'rule' }],
]);

const GLYPHS = {
  'angle-double-left': ChevronsLeft,
  'angle-double-right': ChevronsRight,
  'angle-double-small-down': ChevronsDown,
  'angle-double-small-up': ChevronsUp,
  'angle-small-down': ChevronDown,
  'angle-small-left': ChevronLeft,
  'angle-small-right': ChevronRight,
  'angle-small-up': ChevronUp,
  apps: LayoutGrid,
  archive: Archive,
  'arrow-small-right': ArrowRight,
  'arrow-up-right-from-square': SquareArrowOutUpRight,
  'arrows-h': MoveHorizontal,
  bell: Bell,
  bolt: Zap,
  box: Package,
  briefcase: Briefcase,
  browser: AppWindow,
  calendar: Calendar,
  'chart-histogram': ChartColumn,
  check: Check,
  clock: Clock,
  'code-simple': Code,
  coins: Coins,
  copy: Copy,
  'comment-alt': MessageSquare,
  comments: MessagesSquare,
  more: Ellipsis,
  'cross-small': X,
  document: FileText,
  download: Download,
  edit: SquarePen,
  envelope: Mail,
  exchange: ArrowLeftRight,
  eye: Eye,
  'file-edit': FilePen,
  filter: Funnel,
  folder: Folder,
  'folder-open': FolderOpen,
  globe: Globe,
  handshake: Handshake,
  headphones: Headphones,
  home: House,
  'layout-fluid': LayoutDashboard,
  link: Link,
  list: List,
  'list-ordered': ListOrdered,
  'list-check': ListChecks,
  lock: Lock,
  marker: MapPin,
  megaphone: Megaphone,
  palette: Palette,
  pencil: Pencil,
  picture: Image,
  play: Play,
  stop: Square,
  plug: Plug,
  plus: Plus,
  pulse: Activity,
  quote: Quote,
  refresh: RefreshCw,
  'rotate-left': RotateCcw,
  'rotate-right': RotateCw,
  search: Search,
  'settings-sliders': SlidersHorizontal,
  reply: Reply,
  share: Share2,
  sparkles: Sparkles,
  star: Star,
  stats: ChartNoAxesColumnIncreasing,
  target: Target,
  task: SquareCheckBig,
  'task-page': TaskPage,
  'thumbs-up': ThumbsUp,
  'thumbs-up-trust': HandHeart,
  trash: Trash2,
  undo: Undo2,
  user: User,
  users: Users,
  'video-camera-alt': Video,
} as const satisfies Readonly<Record<string, LucideIcon>>;

export type GlyphName = keyof typeof GLYPHS;
export const GLYPH_NAMES = Object.keys(GLYPHS) as readonly GlyphName[];

export interface IconProps {
  readonly name: GlyphName;
  /** The accessible name. Leave it out when the words beside the icon say it. */
  readonly label?: string;
  /** DS-TOK-102 to DS-TOK-105. */
  readonly size?: 'xs' | 'sm' | 'md' | 'lg';
}

export function Icon(props: IconProps): ReactElement {
  const Glyph = GLYPHS[props.name];
  const labelled = props.label !== undefined;
  return (
    <Glyph
      className={`icon icon--${props.size ?? 'md'}`}
      // The size comes from the class; Lucide's own 24px attributes are overridden there.
      strokeWidth={1.75}
      aria-hidden={labelled ? undefined : true}
      aria-label={props.label}
      role={labelled ? 'img' : undefined}
      focusable="false"
    />
  );
}
