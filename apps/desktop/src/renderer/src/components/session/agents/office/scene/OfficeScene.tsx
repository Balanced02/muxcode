// The Night shift scene graph inside the R3F Canvas (DESIGN §6.1 "Agents view styles"): the look, the room, one DeskStation per
// seated agent in seat order, the camera rig, the HUD anchor projector, bloom, and the capped frame ticker. Lazy chunk only.

import { memo, useEffect } from 'react';
import type { AgentNode } from '@shared/agents/viewModel';
import type { MotionBudget } from '../../useMotionBudget';
import type { HudStore } from '../hud/hudStore';
import type { DeskPlacement } from '../officeLayout';
import type { ScreenPalette } from '../screens/drawScreen';
import { AnchorProjector } from './AnchorProjector';
import { CameraRig, type StageInsets } from './CameraRig';
import { DeskStation } from './DeskStation';
import { Effects } from './Effects';
import { FrameTicker } from './FrameTicker';
import { releaseGpuCopies, type OfficeAssets } from './loadOfficeAssets';
import type { OfficeRuntime } from './officeRuntime';
import { Room } from './Room';
import { SceneSetup } from './SceneSetup';

export interface OfficeSceneProps {
  assets: OfficeAssets;
  runtime: OfficeRuntime;
  hud: HudStore;
  /** Seated agents, in seat order, with their desks. */
  seated: readonly { node: AgentNode; placement: DeskPlacement }[];
  desks: readonly DeskPlacement[];
  closeup?: { key: string; placement: DeskPlacement };
  motion: MotionBudget;
  palette: ScreenPalette;
  now: number;
  insets: StageInsets;
  onOpen(key: string): void;
  onHover(key: string | undefined): void;
  onFrame?(): void;
}

// The tab re-renders once a second (its clock) and on every activity update. Inside the Canvas a re-render is not free: R3F
// re-applies the elements' props and asks for a frame, so a still room would render a few times a second for nothing. Everything
// here is memoised on props that only change when the scene does (desks compare their node's `rev`), so a still room renders only
// when something it shows changes (DESIGN §7 motion budget).
const StaticSetup = memo(SceneSetup);
const StaticRoom = memo(Room);
const StaticCamera = memo(CameraRig);
const StaticProjector = memo(AnchorProjector);
const StaticEffects = memo(Effects);
const StaticTicker = memo(FrameTicker);

export function OfficeScene(p: OfficeSceneProps) {
  // The scene lives as long as its renderer: when it goes, the shared templates must let go of that renderer (releaseGpuCopies).
  const { assets } = p;
  useEffect(() => () => releaseGpuCopies(assets), [assets]);
  return (
    <>
      <StaticSetup manifest={p.assets.manifest} runtime={p.runtime} />
      <StaticRoom assets={p.assets} runtime={p.runtime} />
      {p.seated.map(({ node, placement }) => (
        <DeskStation
          key={node.key}
          assets={p.assets}
          runtime={p.runtime}
          node={node}
          placement={placement}
          motion={p.motion}
          palette={p.palette}
          now={p.now}
          onOpen={p.onOpen}
          onHover={p.onHover}
        />
      ))}
      <StaticCamera manifest={p.assets.manifest} runtime={p.runtime} hud={p.hud} desks={p.desks} closeup={p.closeup} motion={p.motion} insets={p.insets} />
      <StaticProjector runtime={p.runtime} hud={p.hud} />
      <StaticEffects manifest={p.assets.manifest} onFrame={p.onFrame} />
      <StaticTicker runtime={p.runtime} motion={p.motion} />
    </>
  );
}
