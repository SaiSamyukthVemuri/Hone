"use client";

import Image from "next/image";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import posterImage from "@/app/_media/treatment-memory-setup-frame.png";
import { ANALYTICS_EVENTS, FILM, POSITIONING } from "@/lib/marketing/content";

type Start = "deciding" | "auto" | "manual";

const PLAY_WHEN_VISIBLE = 0.5;

type SaveDataNavigator = Navigator & { connection?: { saveData?: boolean } };

export function ProductFilm({
  autoplay = false,
  bleed = false,
  framed = false,
  className = "",
}: {
  autoplay?: boolean;
  bleed?: boolean;
  framed?: boolean;
  className?: string;
}) {
  const [start, setStart] = useState<Start>(autoplay ? "deciding" : "manual");
  const [awaitingStart, setAwaitingStart] = useState(!autoplay);
  const [mounted, setMounted] = useState(false);
  const [paused, setPaused] = useState(true);
  const [ready, setReady] = useState(false);

  const frameRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const startRef = useRef<HTMLButtonElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const pageMayStart = useRef(false);
  const heldByPerson = useRef(false);
  const refused = useRef(false);
  const transcriptId = useId();

  const returnToPoster = useCallback(() => {
    const hadFocus = document.activeElement === toggleRef.current;
    flushSync(() => setAwaitingStart(true));
    if (hadFocus) startRef.current?.focus();
  }, []);

  const attemptPlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    const attempt = el.play();
    attempt?.catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      refused.current = true;
      returnToPoster();
    });
  }, [returnToPoster]);

  function startByPerson() {
    heldByPerson.current = false;
    refused.current = false;
    flushSync(() => {
      setMounted(true);
      setAwaitingStart(false);
    });
    toggleRef.current?.focus();
    attemptPlay();
  }

  function toggle() {
    const el = videoRef.current;
    if (!el) {
      startByPerson();
      return;
    }
    if (el.paused) {
      heldByPerson.current = false;
      attemptPlay();
    } else {
      heldByPerson.current = true;
      el.pause();
    }
  }

  useEffect(() => {
    if (!autoplay) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const saveData = (navigator as SaveDataNavigator).connection?.saveData === true;
    const manual = reduce.matches || saveData;
    pageMayStart.current = !manual;
    setStart(manual ? "manual" : "auto");
    setAwaitingStart(manual);

    const onChange = () => {
      if (!reduce.matches) return;
      pageMayStart.current = false;
      videoRef.current?.pause();
      setStart("manual");
      if (!videoRef.current) returnToPoster();
    };
    reduce.addEventListener("change", onChange);
    return () => reduce.removeEventListener("change", onChange);
  }, [autoplay, returnToPoster]);

  useEffect(() => {
    if (start !== "auto") return;
    const frame = frameRef.current;
    if (!frame || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.intersectionRatio >= PLAY_WHEN_VISIBLE) {
          if (!pageMayStart.current || heldByPerson.current || refused.current) return;
          if (!videoRef.current) flushSync(() => setMounted(true));
          attemptPlay();
        } else if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause();
        }
      },
      { threshold: PLAY_WHEN_VISIBLE },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, [start, attemptPlay]);

  const showToggle = start !== "deciding" && !awaitingStart;

  return (
    <figure
      className={`m-0 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 ${className}`}
    >
      <div
        ref={frameRef}
        className={`relative col-span-2 overflow-hidden bg-band sm:rounded-[var(--mk-radius-frame)] ${
          bleed ? "mk-bleed" : ""
        } ${framed ? "ring-1 ring-[color:var(--color-hairline-strong)] sm:shadow-[var(--mk-shadow-frame)]" : ""}`}
        style={{ aspectRatio: `${FILM.width} / ${FILM.height}` }}
      >

        <Image
          src={posterImage}
          alt=""
          priority
          sizes={
            bleed
              ? "(min-width: 1640px) 1400px, (min-width: 640px) 86vw, 100vw"
              : "(min-width: 1640px) 1400px, 86vw"
          }
          className="absolute inset-0 h-full w-full object-cover"
        />
        {mounted ? (
          <video
            ref={videoRef}
            className={`absolute inset-0 h-full w-full object-cover ${ready ? "" : "opacity-0"}`}
            src={FILM.src}
            muted
            loop
            playsInline
            preload="none"
            aria-label={FILM.accessibleName}
            aria-describedby={transcriptId}
            width={FILM.width}
            height={FILM.height}
            onPlay={() => setPaused(false)}
            onPause={() => setPaused(true)}
            onLoadedData={() => setReady(true)}
          />
        ) : null}
        {awaitingStart ? (
          <button
            ref={startRef}
            type="button"
            onClick={startByPerson}
            data-event={ANALYTICS_EVENTS.filmPlay}
            aria-describedby={transcriptId}
            className="absolute inset-0 flex items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[color:var(--color-paper)]"
          >
            <span
              aria-hidden="true"
              className="flex h-16 w-16 items-center justify-center rounded-full border border-white/70 bg-[color:var(--color-band)]/60 sm:h-[4.5rem] sm:w-[4.5rem]"
            >
              <span
                className="ml-[0.3rem] block h-0 w-0"
                style={{
                  borderTop: "0.6rem solid transparent",
                  borderBottom: "0.6rem solid transparent",
                  borderLeft: "1rem solid var(--color-paper)",
                }}
              />
            </span>
            <span className="sr-only">{`Play: ${FILM.accessibleName}`}</span>
          </button>
        ) : null}
      </div>

      <div id={transcriptId} className="sr-only">
        <p>{`Transcript of the ${FILM.durationSeconds}-second silent film, in order:`}</p>
        <ol>
          {FILM.transcript.map((card) => (
            <li key={card}>{card}</li>
          ))}
        </ol>
      </div>

      <div className="col-start-2 row-start-2 flex min-h-11 items-center pt-3">
        {showToggle ? (
          <button
            ref={toggleRef}
            type="button"
            onClick={toggle}
            data-event={paused ? ANALYTICS_EVENTS.filmPlay : undefined}
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-white/25 px-3 text-[0.875rem] font-medium text-paper transition-colors duration-[var(--hone-duration-ui)] hover:border-white/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-paper)] sm:px-4"
          >
            <span aria-hidden="true" className="flex h-3.5 w-3.5 items-center justify-center">
              {paused ? (
                <span
                  className="ml-0.5 block h-0 w-0"
                  style={{
                    borderTop: "0.4375rem solid transparent",
                    borderBottom: "0.4375rem solid transparent",
                    borderLeft: "0.6875rem solid currentColor",
                  }}
                />
              ) : (
                <span className="flex h-3.5 gap-[3px]">
                  <span className="block w-[4px] rounded-[1px] bg-current" />
                  <span className="block w-[4px] rounded-[1px] bg-current" />
                </span>
              )}
            </span>
            <span className="max-sm:sr-only">{paused ? "Play" : "Pause"}</span>
            <span className="sr-only"> the product film</span>
          </button>
        ) : null}
      </div>

      <figcaption className="col-start-1 row-start-2 pt-3 text-[0.8125rem] leading-[1.5] text-[color:var(--color-onband-muted)]">
        {POSITIONING.demoDataLabel}
      </figcaption>
    </figure>
  );
}
