import type { ComponentType } from "react";
import { ContextScreen } from "../screens/context/index.tsx";
import { FirstRunScreen } from "../screens/firstrun/index.tsx";
import { GraphScreen } from "../screens/graph/index.tsx";
import { ItemScreen } from "../screens/item/index.tsx";
import { LiveScreen } from "../screens/live/index.tsx";
import { MapScreen } from "../screens/map/index.tsx";
import { NotFoundScreen } from "../screens/notfound/index.tsx";
import { RulesScreen } from "../screens/rules/index.tsx";
import { SessionScreen } from "../screens/session/index.tsx";
import { SessionsScreen } from "../screens/sessions/index.tsx";
import { TestsScreen } from "../screens/tests/index.tsx";
import { TrendsScreen } from "../screens/trends/index.tsx";
import { VendorsScreen } from "../screens/vendors/index.tsx";
import type { Route } from "../store.ts";

/** The screen of each route; each lives in `screens/<route>/index.tsx`. */
export const SCREENS: Record<Route, ComponentType> = {
  context: ContextScreen,
  item: ItemScreen,
  sessions: SessionsScreen,
  session: SessionScreen,
  vendors: VendorsScreen,
  map: MapScreen,
  structure: GraphScreen,
  tests: TestsScreen,
  rules: RulesScreen,
  live: LiveScreen,
  trends: TrendsScreen,
  firstrun: FirstRunScreen,
  notfound: NotFoundScreen,
};
