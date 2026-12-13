"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Cpu, Library, MessageSquareText, Settings } from "lucide-react";
import { Modal } from "./dialogs";
import "./quick-tour.css";

const preference = "orbit-ui:quick-tour-v1";
const stops = [
  {
    page: "Playground",
    label: "Chat",
    icon: MessageSquareText,
    title: "Start a conversation",
    text: "Send a message to your local model. Use the model menu to switch models. Your chat history stays in this browser.",
  },
  {
    page: "Models",
    label: "Models",
    icon: Library,
    title: "Find a model that fits",
    text: "Download a model or import a GGUF file. Check its memory estimate before loading it. Overview shows live CPU and memory use.",
  },
  {
    page: "Inference",
    label: "Inference",
    icon: Cpu,
    title: "Choose how much to remember",
    text: "Start with Balanced. A longer context lets the model use more of the conversation, but needs more memory. Choose Alongside other apps to keep your computer responsive.",
  },
  {
    page: "Settings",
    label: "Settings",
    icon: Settings,
    title: "Make Orbit yours",
    text: "Change the theme in Appearance or set up Tailscale in Remote access. Advanced mode adds benchmarks and app keys. Replay this guide with Quick tour.",
  },
];

export function useQuickTour(ready: boolean) {
  const [visible, setVisible] = useState(false);
  const offer = useRef(false);
  useEffect(() => {
    // Don't interrupt someone following a link to a particular chat or setting.
    try {
      offer.current = !window.location.hash && !localStorage.getItem(preference);
    } catch {
      // The guide is always available manually when storage is disabled.
    }
  }, []);
  useEffect(() => {
    if (!ready || !offer.current) return;
    const timer = window.setTimeout(() => {
      offer.current = false;
      if (!document.querySelector("dialog[open]")) setVisible(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [ready]);

  const close = () => {
    offer.current = false;
    setVisible(false);
    try {
      localStorage.setItem(preference, "done");
    } catch {
      // Dismiss for this session.
    }
  };
  return { visible, open: () => setVisible(true), close };
}

export function QuickTour({ close, navigate }: { close: () => void; navigate: (page: string) => void }) {
  const [index, setIndex] = useState(0);
  const step = stops[index];
  const last = index === stops.length - 1;
  const card = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = document.querySelector<HTMLElement>(`.console-rail nav a[href="#${step.page.toLowerCase()}"]`);
    const panel = card.current!;
    const marker = ring.current!;
    if (!target) return;
    const place = () => {
      const box = target.getBoundingClientRect();
      const horizontal = window.matchMedia("(max-width: 760px)").matches;
      const left = horizontal ? (innerWidth - panel.offsetWidth) / 2 : box.right + 24;
      const top = horizontal ? box.bottom + 18 : Math.max(12, Math.min(box.top, innerHeight - panel.offsetHeight - 12));
      const fits =
        box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth && top + panel.offsetHeight <= innerHeight - 12;
      marker.hidden = !fits;
      panel.style.left = fits ? left + "px" : "";
      panel.style.top = fits ? top + "px" : "";
      panel.style.margin = fits ? "0" : "";
      Object.assign(marker.style, { left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" });
    };
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(target);
    place();
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [step]);

  return (
    <Modal className="quick-tour" aria-label="Orbit quick tour" close={close}>
      <div ref={ring} className="tour-marker" aria-hidden="true" />
      <div ref={card} className="tour-card orbit-dialog">
        <header>
          <span>
            Quick tour · {index + 1} of {stops.length}
          </span>
          <button type="button" onClick={close}>
            Skip tour
          </button>
        </header>
        <div className="tour-progress" aria-hidden="true">
          {stops.map((stop, i) => (
            <i key={stop.page} data-lit={i <= index} />
          ))}
        </div>
        <div aria-live="polite" aria-atomic="true">
          <div className="tour-location">
            <step.icon size={18} />
            {step.label}
          </div>
          <h2>{step.title}</h2>
          <p>{step.text}</p>
        </div>
        <footer>
          <button
            type="button"
            className="tour-go"
            onClick={() => {
              close();
              navigate(step.page);
            }}
          >
            Open {step.label}
          </button>
          {index > 0 && (
            <button type="button" onClick={() => setIndex(index - 1)}>
              Back
            </button>
          )}
          <button type="button" className="primary" onClick={() => (last ? close() : setIndex(index + 1))}>
            {last ? "Done" : "Next"}
            {!last && <ArrowRight size={14} />}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
