import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { LucideIcon } from "lucide-react";
import { BookOpenCheck, CarFront, LayoutDashboard, Menu, UsersRound } from "lucide-react";

export type BottomNavTab = "home" | "employees" | "training" | "cars" | "more";
type PageTab = Exclude<BottomNavTab, "more">;

const tabs: Array<{ id: PageTab; label: string; icon: LucideIcon }> = [
  { id: "home", label: "Home", icon: LayoutDashboard },
  { id: "employees", label: "Employees", icon: UsersRound },
  { id: "training", label: "Training", icon: BookOpenCheck },
  { id: "cars", label: "Cars", icon: CarFront }
];

/** full: icons with labels. compact: a small icon-only pill. The bar never leaves the screen. */
type Mode = "full" | "compact";

const compactAfter = 48;   // px scrolled down before the labels fold away
const expandOnUpBy = 8;    // px of upward scrolling that brings the labels back

/** Follows a scroll container: compact while reading down the page, full at the top or when scrolling up. */
function useScrollMode(scrollRef: RefObject<HTMLElement | null>, resetKey: unknown): Mode {
  const [mode, setMode] = useState<Mode>("full");
  useEffect(() => { setMode("full"); }, [resetKey]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let last = element.scrollTop, upRun = 0, frame = 0;
    const update = () => {
      frame = 0;
      const top = element.scrollTop;
      const delta = top - last;
      last = top;
      if (top <= compactAfter) { upRun = 0; setMode("full"); return; }
      // Rubber-band overscroll at the bottom on iOS reports small upward moves; ignore them there.
      const atBottom = top + element.clientHeight >= element.scrollHeight - 2;
      if (delta > 0) { upRun = 0; setMode("compact"); }
      else if (delta < 0 && !atBottom) { upRun -= delta; if (upRun >= expandOnUpBy) setMode("full"); }
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => { element.removeEventListener("scroll", onScroll); if (frame) cancelAnimationFrame(frame); };
  }, [scrollRef]);
  return mode;
}

/**
 * Phone and tablet navigation: four page tabs in a pill, plus a round "More" button that opens the
 * full sidebar. The highlight glides to the selected tab. Only shown where the sidebar is a drawer.
 */
export function BottomNav({ active, onSelect, onMore, moreOpen, scrollRef, resetKey }: {
  active: BottomNavTab; onSelect: (tab: PageTab) => void; onMore: () => void; moreOpen: boolean;
  scrollRef: RefObject<HTMLElement | null>; resetKey: unknown;
}) {
  const scrollMode = useScrollMode(scrollRef, resetKey);
  const mode: Mode = moreOpen ? "full" : scrollMode;
  const selected: BottomNavTab = moreOpen ? "more" : active;

  const groupRef = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<PageTab, HTMLButtonElement>());
  // Remember the last page tab so the highlight rests there (faded) while "More" is selected.
  const [lastPageTab, setLastPageTab] = useState<PageTab>(selected === "more" ? "home" : selected);
  useEffect(() => { if (selected !== "more") setLastPageTab(selected); }, [selected]);
  const pillTab = selected === "more" ? lastPageTab : selected;
  const [pill, setPill] = useState<{ x: number; width: number } | null>(null);

  // Measure the selected tab and move the highlight there. The ResizeObserver keeps it on the tab
  // while the labels fold or unfold, so it follows through the size change.
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const measure = () => {
      const button = buttons.current.get(pillTab);
      if (button) setPill({ x: button.offsetLeft, width: button.offsetWidth });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    buttons.current.forEach(button => observer.observe(button));
    return () => observer.disconnect();
  }, [pillTab]);

  return <nav className={`bottom-nav is-${mode}`} aria-label="Main navigation">
    <div className="bottom-nav-tabs" ref={groupRef}>
      {pill && <span className={`bottom-nav-pill ${selected === "more" ? "is-resting" : ""}`} aria-hidden="true" style={{ transform: `translateX(${pill.x}px)`, width: pill.width }} />}
      {tabs.map(tab => <button key={tab.id} type="button" ref={element => { if (element) buttons.current.set(tab.id, element); else buttons.current.delete(tab.id); }}
        className={selected === tab.id ? "active" : ""} aria-current={selected === tab.id ? "page" : undefined} aria-label={tab.label}
        onClick={() => onSelect(tab.id)}>
        <tab.icon size={20} aria-hidden="true" /><span>{tab.label}</span>
      </button>)}
    </div>
    <button type="button" className={`bottom-nav-more ${selected === "more" ? "active" : ""}`} aria-label="More" aria-expanded={moreOpen} onClick={onMore}>
      <Menu size={20} aria-hidden="true" /><span>More</span>
    </button>
  </nav>;
}
