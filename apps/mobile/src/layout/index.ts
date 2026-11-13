// The tablet layout (DESIGN §6.17 "On a tablet"): the pure arithmetic, the selection, and the React pieces that read them.

export * from './windowClass';
export { selectSession, splitSelection, type SplitSelection } from './selection';
export { useOpenSession, useSelectedSession, useTabBarInset, useWindowClass, type WindowSize } from './hooks';
export { Column, type ColumnProps } from './Column';
export { SideRail } from './SideRail';
