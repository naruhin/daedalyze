/**
 * The design primitives of the Loadout look. Screens import from here:
 *   import { Panel, SectionHeader, StatTile, CapacityBar } from "../../ui/index.ts";
 * Generic building blocks that predate the redesign (Button, Segmented,
 * SourceLink, ErrorView, Loading) are re-exported from components.tsx.
 */
import "./lists.css";

export {
  Button,
  ErrorView,
  FIELD,
  kindColor,
  Loading,
  Segmented,
  SourceLink,
} from "../components.tsx";
export { CapacityBar, CapacityLegend, type CapacitySegment } from "./CapacityBar.tsx";
export { Icon, type IconName, Mark } from "./icons.tsx";
export {
  BigNumber,
  Chip,
  Emblem,
  EmptyState,
  Kbd,
  KeyHint,
  KindChip,
  KindDot,
  KindIcon,
  KindTag,
  kindStyle,
  type LevelName,
  LevelTag,
  OriginTag,
  type OriginTagKind,
  originTagOf,
  PageHeader,
  Panel,
  type PanelTone,
  Placeholder,
  SectionHeader,
  StatTile,
} from "./primitives.tsx";
export { Sparkline, type SparkPoint } from "./Sparkline.tsx";
export { Term } from "./Term.tsx";
