// @vitest-environment jsdom
// The Effort dragger (DESIGN §6.1, §4 colour tokens; ARCHITECTURE §5.8): one slider over Default · Low · Medium · High · Extra high ·
// Max · Ultracode instead of seven pills. Ultracode is the top stop rather than a switch beside them; it needs an xhigh-capable model, so
// on a model without xhigh it stays drawn as a dimmed tick the thumb skips, with its reason on hover. The thumb is the single tab stop and
// carries the slider's aria; the ultracode sheen runs only while Ultracode is the choice.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EffortLevel } from '@shared/models';
import { ULTRACODE_CHOICE, type EffortChoice } from '@shared/effort';
import { EffortControl } from '../../../../src/renderer/src/components/session/EffortControl';
import { installDomShims } from './fixtures';

const ALL: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const BASE: EffortLevel[] = ['low', 'medium', 'high'];

/** The effort popover, measured in the browser: a 312 px track with a 14 px thumb, so the stops span 298 px from x = 107. */
const TRACK = { left: 100, width: 312 };
const INSET = 7;
const STEP = (TRACK.width - INSET * 2) / 6;
/** Viewport x of stop `i` (+ an optional nudge in px). */
const at = (i: number, nudge = 0) => TRACK.left + INSET + i * STEP + nudge;

beforeAll(installDomShims);
afterEach(cleanup);

const thumb = () => screen.getByTestId('effort-thumb');
const valueLabel = () => screen.getByTestId('effort-value');

/** The stops in order, as `<data-effort>:<enabled>`. */
const stops = () =>
  [...screen.getByTestId('effort-track').querySelectorAll<HTMLElement>('[data-effort]')].map((s) => `${s.dataset.effort}:${s.dataset.enabled}`);

const tick = (choice: EffortChoice) => screen.getByTestId('effort-track').querySelector<HTMLElement>(`[data-effort="${choice ?? 'default'}"]`)!;

/** jsdom lays nothing out: the track only has a width because the test says so. */
function measured(): HTMLElement {
  const track = screen.getByTestId('effort-track');
  track.getBoundingClientRect = () =>
    ({ ...TRACK, top: 0, bottom: 20, height: 20, right: TRACK.left + TRACK.width, x: TRACK.left, y: 0, toJSON: () => ({}) }) as DOMRect;
  return track;
}

/** The control is controlled by its caller; this stands in for the session (or the New session popover) holding the choice. */
function Dragger({ start = null, supported = ALL, onPick, ...rest }: { start?: EffortChoice; supported?: EffortLevel[]; onPick?: (c: EffortChoice) => void; disabled?: boolean }) {
  const [value, setValue] = useState<EffortChoice>(start);
  return (
    <EffortControl
      value={value}
      supported={supported}
      onChange={(choice) => {
        setValue(choice);
        onPick?.(choice);
      }}
      {...rest}
    />
  );
}

describe('the seven stops', () => {
  it('draws every choice in order, the ones the model lacks included', () => {
    render(<EffortControl value={null} supported={BASE} onChange={() => {}} modelName="Base" />);
    expect(stops()).toEqual([
      'default:true', 'low:true', 'medium:true', 'high:true', 'xhigh:false', 'max:false', 'ultracode:false',
    ]);
  });

  it('names the current choice in full in the header row, and only the two ends under the track', () => {
    const view = render(<EffortControl value={'xhigh'} supported={ALL} onChange={() => {}} />);
    expect(valueLabel().textContent).toBe('Extra high');
    // Nothing else is labelled: the ends are the only names under the track (that crowding is what the pills had).
    expect(screen.getAllByText('Default')).toHaveLength(1);
    expect(screen.queryByText('Med')).toBeNull();
    expect(screen.queryByText('X-high')).toBeNull();
    view.rerender(<EffortControl value={ULTRACODE_CHOICE} supported={ALL} onChange={() => {}} />);
    expect(valueLabel().textContent).toBe('Ultracode');
    expect(screen.getAllByText('Ultracode')).toHaveLength(2);   // the value label and the right end of the scale
  });

  it('puts the thumb and the filled track on the current stop', () => {
    render(<EffortControl value={'medium'} supported={ALL} onChange={() => {}} />);
    expect(thumb().style.left).toBe('calc(7px + 0.3333 * (100% - 14px))');
    expect(screen.getByTestId('effort-fill').style.width).toBe('calc(7px + 0.3333 * (100% - 14px))');
    expect(tick(ULTRACODE_CHOICE).style.left).toBe('calc(7px + 1 * (100% - 14px))');   // the far end of the track
    expect(tick(null).style.left).toBe('calc(7px + 0 * (100% - 14px))');
  });

  it('names a stop on hover, with its description or the reason it cannot be reached', async () => {
    render(<EffortControl value={null} supported={BASE} onChange={() => {}} modelName="Base" />);
    await act(async () => {
      fireEvent.pointerEnter(tick(ULTRACODE_CHOICE));
      fireEvent.focus(tick(ULTRACODE_CHOICE));
    });
    await waitFor(() => expect(screen.getByText('Needs an xhigh-capable model')).toBeTruthy());
    await act(async () => {
      fireEvent.pointerEnter(tick('max'));
      fireEvent.focus(tick('max'));
    });
    await waitFor(() => expect(screen.getByText("Max isn't available for Base")).toBeTruthy());
  });
});

describe('the slider aria', () => {
  it('counts the stops the thumb can reach, and says the choice in full', () => {
    const view = render(<EffortControl value={'xhigh'} supported={ALL} onChange={() => {}} />);
    const slider = screen.getByRole('slider', { name: 'Effort' });
    expect(slider).toBe(thumb());
    expect([slider.getAttribute('aria-valuemin'), slider.getAttribute('aria-valuenow'), slider.getAttribute('aria-valuemax')]).toEqual(['0', '4', '6']);
    expect(slider.getAttribute('aria-valuetext')).toBe('Extra high');
    expect(slider.getAttribute('aria-disabled')).toBeNull();

    // On a model with three levels the scale is four stops long, not seven: the dimmed ones are not positions it can take.
    view.rerender(<EffortControl value={'high'} supported={BASE} onChange={() => {}} />);
    expect([slider.getAttribute('aria-valuenow'), slider.getAttribute('aria-valuemax')]).toEqual(['3', '3']);
    view.rerender(<EffortControl value={ULTRACODE_CHOICE} supported={ALL} onChange={() => {}} />);
    expect(slider.getAttribute('aria-valuetext')).toBe('Ultracode');
  });

  it('is the single tab stop', () => {
    render(<EffortControl value={'low'} supported={ALL} onChange={() => {}} />);
    const tabbable = [...screen.getByTestId('effort-control').querySelectorAll<HTMLElement>('[tabindex]')].filter((el) => el.tabIndex >= 0);
    expect(tabbable).toEqual([thumb()]);
  });

  it('says so when the model has no effort setting, or the control is not usable yet', () => {
    const view = render(<EffortControl value={null} supported={[]} onChange={() => {}} modelName="Haiku" />);
    expect(thumb().getAttribute('aria-disabled')).toBe('true');
    expect([thumb().getAttribute('aria-valuenow'), thumb().getAttribute('aria-valuemax')]).toEqual(['0', '0']);
    expect(stops()).toEqual(['default:true', 'low:false', 'medium:false', 'high:false', 'xhigh:false', 'max:false', 'ultracode:false']);
    view.rerender(<EffortControl value={null} supported={ALL} onChange={() => {}} disabled />);
    expect(thumb().getAttribute('aria-disabled')).toBe('true');
  });
});

describe('the keyboard', () => {
  it('moves one stop at a time in both axes', () => {
    const onPick = vi.fn();
    render(<Dragger start="medium" onPick={onPick} />);
    fireEvent.keyDown(thumb(), { key: 'ArrowRight' });
    expect(onPick).toHaveBeenLastCalledWith('high');
    fireEvent.keyDown(thumb(), { key: 'ArrowUp' });
    expect(onPick).toHaveBeenLastCalledWith('xhigh');
    fireEvent.keyDown(thumb(), { key: 'ArrowLeft' });
    expect(onPick).toHaveBeenLastCalledWith('high');
    fireEvent.keyDown(thumb(), { key: 'ArrowDown' });
    expect(onPick).toHaveBeenLastCalledWith('medium');
  });

  it('reaches Ultracode at the top and stops there — a slider does not wrap', () => {
    const onPick = vi.fn();
    render(<Dragger start="max" onPick={onPick} />);
    fireEvent.keyDown(thumb(), { key: 'ArrowRight' });
    expect(onPick).toHaveBeenLastCalledWith(ULTRACODE_CHOICE);
    expect(thumb().dataset.value).toBe('ultracode');
    onPick.mockClear();
    fireEvent.keyDown(thumb(), { key: 'ArrowRight' });
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(thumb(), { key: 'ArrowLeft' });
    expect(onPick).toHaveBeenLastCalledWith('max');
  });

  it('stops at Default at the bottom', () => {
    const onPick = vi.fn();
    render(<Dragger start="low" onPick={onPick} />);
    fireEvent.keyDown(thumb(), { key: 'ArrowLeft' });
    expect(onPick).toHaveBeenLastCalledWith(null);
    onPick.mockClear();
    fireEvent.keyDown(thumb(), { key: 'ArrowLeft' });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('skips the stops the model does not accept', () => {
    const onPick = vi.fn();
    render(<Dragger start="high" supported={BASE} onPick={onPick} />);
    fireEvent.keyDown(thumb(), { key: 'ArrowRight' });   // High is the last one Base accepts: xhigh, max and ultracode are not positions
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(thumb(), { key: 'End' });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('Home and End land on the ends of what the model accepts', () => {
    const onPick = vi.fn();
    const view = render(<Dragger start="medium" onPick={onPick} />);
    fireEvent.keyDown(thumb(), { key: 'End' });
    expect(onPick).toHaveBeenLastCalledWith(ULTRACODE_CHOICE);
    fireEvent.keyDown(thumb(), { key: 'Home' });
    expect(onPick).toHaveBeenLastCalledWith(null);
    view.unmount();

    const base = vi.fn();
    render(<Dragger start="low" supported={BASE} onPick={base} />);
    fireEvent.keyDown(thumb(), { key: 'End' });
    expect(base).toHaveBeenLastCalledWith('high');
  });

  it('ignores every other key, and every key while it is disabled', () => {
    const onPick = vi.fn();
    render(<Dragger start="medium" onPick={onPick} disabled />);
    for (const key of ['ArrowRight', 'Home', 'End', 'Enter']) fireEvent.keyDown(thumb(), { key });
    expect(onPick).not.toHaveBeenCalled();
    cleanup();

    const live = vi.fn();
    render(<Dragger start="medium" onPick={live} />);
    for (const key of ['Enter', ' ', 'a', 'Escape']) fireEvent.keyDown(thumb(), { key });
    expect(live).not.toHaveBeenCalled();
  });
});

describe('the pointer', () => {
  it('jumps to the stop nearest a click anywhere on the track, and focuses the thumb', () => {
    const onPick = vi.fn();
    render(<Dragger start={null} onPick={onPick} />);
    const track = measured();
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: at(3, 9) });   // 9 px past High, well short of Extra high
    expect(onPick).toHaveBeenLastCalledWith('high');
    expect(document.activeElement).toBe(thumb());
    fireEvent.pointerUp(track, { pointerId: 1 });
  });

  it('tracks a drag, and keeps tracking one that leaves the popover', () => {
    const onPick = vi.fn();
    render(<Dragger start={null} onPick={onPick} />);
    const track = measured();
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: at(1) });
    expect(onPick).toHaveBeenLastCalledWith('low');
    fireEvent.pointerMove(track, { pointerId: 1, clientX: at(4) });
    expect(onPick).toHaveBeenLastCalledWith('xhigh');
    // Pointer capture keeps the moves coming even once the pointer is far outside the track; it parks on the end stop.
    fireEvent.pointerMove(track, { pointerId: 1, clientX: at(6, 600) });
    expect(onPick).toHaveBeenLastCalledWith(ULTRACODE_CHOICE);
    fireEvent.pointerMove(track, { pointerId: 1, clientX: at(0, -600) });
    expect(onPick).toHaveBeenLastCalledWith(null);

    // Released: hovering across the track no longer moves anything.
    fireEvent.pointerUp(track, { pointerId: 1 });
    onPick.mockClear();
    fireEvent.pointerMove(track, { pointerId: 1, clientX: at(5) });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('never lands on a stop the model does not accept', () => {
    const onPick = vi.fn();
    render(<Dragger start={null} supported={BASE} onPick={onPick} />);
    const track = measured();
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: at(6) });   // dragged onto Ultracode
    expect(onPick).toHaveBeenLastCalledWith('high');
    fireEvent.pointerMove(track, { pointerId: 1, clientX: at(4) });   // and onto Extra high
    expect(onPick).toHaveBeenLastCalledWith('high');
    expect(onPick).toHaveBeenCalledTimes(1);   // the second move is the same stop: no second onChange
    fireEvent.pointerUp(track, { pointerId: 1 });
  });

  it('ignores a right-click and a disabled control', () => {
    const onPick = vi.fn();
    const view = render(<Dragger start={null} onPick={onPick} />);
    fireEvent.pointerDown(measured(), { button: 2, pointerId: 1, clientX: at(5) });
    expect(onPick).not.toHaveBeenCalled();
    view.unmount();

    const off = vi.fn();
    render(<Dragger start={null} onPick={off} disabled />);
    const track = measured();
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: at(5) });
    fireEvent.pointerMove(track, { pointerId: 1, clientX: at(2) });
    expect(off).not.toHaveBeenCalled();
  });
});

describe('the ultracode sheen', () => {
  it('runs on the filled track, the thumb and the value label — only while Ultracode is the choice', () => {
    const view = render(<EffortControl value={'max'} supported={ALL} onChange={() => {}} />);
    const sheened = () => [screen.getByTestId('effort-fill'), thumb(), valueLabel()].filter((el) => /\bsheen-(fill|text)\b/.test(el.className));
    expect(sheened()).toEqual([]);
    expect(valueLabel().className).toContain('text-text-2');

    view.rerender(<EffortControl value={ULTRACODE_CHOICE} supported={ALL} onChange={() => {}} />);
    expect(screen.getByTestId('effort-fill').className).toContain('sheen-fill');
    expect(thumb().className).toContain('sheen-fill');
    expect(valueLabel().className).toContain('sheen-text');

    view.rerender(<EffortControl value={'xhigh'} supported={ALL} onChange={() => {}} />);
    expect(sheened()).toEqual([]);   // xhigh is what ultracode runs at, but it is not ultracode
  });
});
