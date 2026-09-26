// An app's tile in the app window (not the overlay): AppTile with the icon main has for the bundle id, asked for on first draw.

import { useAppIcon } from '../../state/computerStore';
import { AppTile } from './AppTile';

export function AppIcon({ app, size, className }: { app: { bundleId: string; name: string }; size?: number; className?: string }) {
  const icon = useAppIcon(app.bundleId);
  return <AppTile name={app.name} icon={icon} size={size} className={className} />;
}
