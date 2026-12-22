import type { ComponentType } from "react";
import { ContextScreen } from "../screens/context/index.tsx";
import { FirstRunScreen } from "../screens/firstrun/index.tsx";
import { ItemScreen } from "../screens/item/index.tsx";
import { MapScreen } from "../screens/map/index.tsx";
import { NotFoundScreen } from "../screens/notfound/index.tsx";
import { SessionScreen } from "../screens/session/index.tsx";
import { SessionsScreen } from "../screens/sessions/index.tsx";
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
  firstrun: FirstRunScreen,
  notfound: NotFoundScreen,
};
