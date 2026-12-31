import { createElement, useEffect, useRef } from 'react';
import { karaokeLineDuration } from '@/lib/lyrics';
import { LyricLineButton } from './LyricLineButton';
import type { ILyricsListProps, ILyricsListView } from './LyricsList.types';

/** Centres `line` in `box` without moving any scrolling ancestor. */
function scrollWithin(box: HTMLDivElement | null, line: HTMLElement | null) {
  if (!line || typeof box?.scrollTo !== 'function') return;
  const offset = line.getBoundingClientRect().top - box.getBoundingClientRect().top;
  box.scrollTo({
    top: box.scrollTop + offset - (box.clientHeight - line.offsetHeight) / 2,
    behavior: 'smooth',
  });
}

export function useLyricsList({
  lines,
  activeIndex,
  onLineClick,
  scrollsOwnBoxOnly,
  baseClassName,
  activeClassName,
  pastClassName,
  idleClassName,
}: ILyricsListProps): ILyricsListView {
  const activeLineRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // `scrollIntoView` is absent in jsdom and some non-DOM environments; guard
    // so the active-line autoscroll degrades gracefully instead of throwing.
    const line = activeLineRef.current;
    if (scrollsOwnBoxOnly) scrollWithin(containerRef.current, line);
    else if (typeof line?.scrollIntoView === 'function') {
      line.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeIndex, scrollsOwnBoxOnly]);

  const lineButtons = lines.map((line, index) =>
    createElement(LyricLineButton, {
      key: index,
      text: line.text,
      time: line.time,
      isActive: index === activeIndex,
      isPast: index < activeIndex,
      duration: index === activeIndex ? karaokeLineDuration(lines, index) : undefined,
      onSelect: onLineClick,
      activeRef: activeLineRef,
      baseClassName,
      activeClassName,
      pastClassName,
      idleClassName,
    })
  );

  return { activeLineRef, containerRef, lineButtons };
}
