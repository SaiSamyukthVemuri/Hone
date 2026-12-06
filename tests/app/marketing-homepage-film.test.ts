import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { FILM, ANALYTICS_EVENTS } from "@/lib/marketing/content";

const ROOT = process.cwd();

function codeOnly(src: string): string {
  return src.replace(/^\s*\/\/.*$/gm, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
}

const PLAYER_RAW = readFileSync(
  join(ROOT, "app/_components/marketing/ProductFilm.tsx"),
  "utf8",
);
const PLAYER = codeOnly(PLAYER_RAW);
const PAGE = readFileSync(join(ROOT, "app/page.tsx"), "utf8");

describe("the comment stripper itself", () => {
  it("drops prose and keeps code", () => {
    const src = ["// there is no autoPlay here", "const autoPlay = 1;"].join("\n");
    expect(codeOnly(src)).toContain("const autoPlay");
    expect(codeOnly(src).match(/autoPlay/g) ?? []).toHaveLength(1);
  });

  it("is not blinded by a line comment containing a block opener", () => {
    const src = ["// see next/* for the rest", "const kept = 1;", "/* real */"].join("\n");
    expect(codeOnly(src)).toContain("const kept");
  });
});

type Box = { type: string; start: number; end: number };

function children(buf: Buffer, start: number, end: number): Box[] {
  const out: Box[] = [];
  let i = start;
  while (i + 8 <= end) {
    let size = buf.readUInt32BE(i);
    const type = buf.toString("latin1", i + 4, i + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(i + 8));
      header = 16;
    } else if (size === 0) {
      size = end - i;
    }
    if (size < header) break;
    out.push({ type, start: i + header, end: i + size });
    i += size;
  }
  return out;
}

function descend(buf: Buffer, path: string[], start: number, end: number): Box | null {
  let scope = { start, end };
  let found: Box | null = null;
  for (const want of path) {
    found = children(buf, scope.start, scope.end).find((b) => b.type === want) ?? null;
    if (!found) return null;
    scope = { start: found.start, end: found.end };
  }
  return found;
}

function trackHandlers(buf: Buffer, moov: Box): string[] {
  return children(buf, moov.start, moov.end)
    .filter((b) => b.type === "trak")
    .map((trak) => {
      const hdlr = descend(buf, ["mdia", "hdlr"], trak.start, trak.end);
      return hdlr ? buf.toString("latin1", hdlr.start + 8, hdlr.start + 12) : "????";
    });
}

const FILM_PATH = join(ROOT, "public", FILM.src.replace(/^\//, ""));

describe("the asset on disk is the asset the constant describes", () => {
  it("FILM.src resolves to a real file under public/", () => {
    expect(() => statSync(FILM_PATH), `${FILM.src} is not on disk`).not.toThrow();
    expect(statSync(FILM_PATH).isFile()).toBe(true);
  });

  it("its duration, dimensions and track list match FILM", () => {
    const buf = readFileSync(FILM_PATH);
    const moov = descend(buf, ["moov"], 0, buf.length);
    expect(moov, "no moov box — not a readable MP4").not.toBeNull();

    const mvhd = descend(buf, ["mvhd"], moov!.start, moov!.end);
    expect(mvhd, "no mvhd box").not.toBeNull();
    const version = buf.readUInt8(mvhd!.start);
    const timescale =
      version === 1 ? buf.readUInt32BE(mvhd!.start + 20) : buf.readUInt32BE(mvhd!.start + 12);
    const duration =
      version === 1
        ? Number(buf.readBigUInt64BE(mvhd!.start + 24))
        : buf.readUInt32BE(mvhd!.start + 16);
    expect(Math.round(duration / timescale)).toBe(FILM.durationSeconds);

    const trak = children(buf, moov!.start, moov!.end).find((b) => b.type === "trak");
    const tkhd = descend(buf, ["tkhd"], trak!.start, trak!.end);
    const w = buf.readUInt32BE(tkhd!.end - 8) >> 16;
    const h = buf.readUInt32BE(tkhd!.end - 4) >> 16;
    expect({ w, h }).toEqual({ w: FILM.width, h: FILM.height });
  });

  it("carries no audio track — the premise for a silent player", () => {
    const buf = readFileSync(FILM_PATH);
    const moov = descend(buf, ["moov"], 0, buf.length)!;
    const handlers = trackHandlers(buf, moov);

    expect(handlers, "expected at least one media track").not.toHaveLength(0);
    expect(handlers).toContain("vide");
    expect(
      handlers.includes("soun"),
      "the film gained an audio track: the player now needs captions and an unmute control before it ships",
    ).toBe(FILM.hasAudioTrack);
    expect(FILM.hasAudioTrack).toBe(false);
  });
});

const filmCall = (src: string): string => src.match(/<ProductFilm\b[^>]*\/>/)?.[0] ?? "";
const HOMEPAGE_CALL = filmCall(PAGE);
const DEMO_CALL = filmCall(readFileSync(join(ROOT, "app/demo/page.tsx"), "utf8"));

function between(from: string, to: string): string {
  const start = PLAYER.indexOf(from);
  expect(start, `marker not found: ${from}`).toBeGreaterThan(-1);
  const end = PLAYER.indexOf(to, start);
  expect(end, `marker not found after ${from}: ${to}`).toBeGreaterThan(start);
  return PLAYER.slice(start, end);
}

describe("autoplay is the homepage's choice, and never against the visitor's", () => {
  it("is opt-in per page: off by default, on only where a page says so", () => {
    expect(PLAYER).toMatch(/autoplay = false/);
    expect(HOMEPAGE_CALL, "homepage film call site not found").not.toBe("");
    expect(HOMEPAGE_CALL).toMatch(/\bautoplay\b/);
    expect(DEMO_CALL, "/demo film call site not found").not.toBe("");
    expect(DEMO_CALL).not.toMatch(/\bautoplay\b/);
  });

  it("starts in code, never through the autoplay ATTRIBUTE", () => {
    expect(PLAYER).not.toMatch(/\bautoPlay\b/);
    expect(PLAYER).not.toMatch(/\bautoplay=/i);
  });

  it("reduced motion and Save-Data both mean: start on the poster", () => {
    expect(PLAYER).toMatch(/matchMedia\("\(prefers-reduced-motion: reduce\)"\)/);
    expect(PLAYER).toMatch(/connection\?\.saveData === true/);
    expect(PLAYER).toMatch(/const manual = reduce\.matches \|\| saveData;/);
    expect(PLAYER).toMatch(/pageMayStart\.current = !manual;/);
    expect(PLAYER).toMatch(/setAwaitingStart\(manual\)/);
  });

  it("reduced motion switched on mid-visit means manual mode, whatever the film is doing", () => {
    const onChange = between("const onChange = () => {", "reduce.addEventListener(");
    expect(onChange).not.toMatch(/\.paused\b/);
    expect(onChange).toMatch(/pageMayStart\.current = false;/);
    expect(onChange).toMatch(/videoRef\.current\?\.pause\(\);/);
    expect(onChange).toMatch(/setStart\("manual"\);/);
    expect(onChange).toMatch(/if \(!videoRef\.current\) returnToPoster\(\);/);
    expect(onChange).not.toMatch(/heldByPerson/);
  });

  it("is muted, inline and looping", () => {
    const video = between("<video", "/>");
    for (const attr of ["muted", "loop", "playsInline"]) {
      expect(video, `<video> is missing ${attr}`).toMatch(new RegExp(`\\b${attr}\\b`));
    }
  });

  it("plays only while half on screen, and a person's Pause is final", () => {
    expect(PLAYER).toMatch(/const PLAY_WHEN_VISIBLE = 0\.5;/);
    const observer = between("new IntersectionObserver(", "observer.observe(");
    expect(observer).toMatch(/threshold: PLAY_WHEN_VISIBLE/);
    expect(observer).toMatch(/entry\.intersectionRatio >= PLAY_WHEN_VISIBLE/);
    expect(observer).not.toMatch(/isIntersecting/);
    expect(observer).toMatch(
      /if \(!pageMayStart\.current \|\| heldByPerson\.current \|\| refused\.current\) return;/,
    );
    expect(observer).toMatch(/\.pause\(\)/);
  });

  it("fetches nothing until playback is wanted", () => {
    expect(PLAYER).toMatch(/\{mounted \? \(\s*<video/);
    expect(between("<video", "/>")).toMatch(/preload="none"/);
  });
});

describe("the control tells the truth, and survives a refusal", () => {
  it("labels itself from what the media element reports, not from intent", () => {
    expect(PLAYER).toMatch(/onPlay=\{\(\) => setPaused\(false\)\}/);
    expect(PLAYER).toMatch(/onPause=\{\(\) => setPaused\(true\)\}/);
    expect(PLAYER).toMatch(/\{paused \? "Play" : "Pause"\}/);
  });

  it("brings the start control back when the browser refuses — but not for its own pause()", () => {
    const attempt = between("const attemptPlay = useCallback(", "function startByPerson()");
    expect(attempt).toMatch(/error\.name === "AbortError"\) return;/);
    expect(attempt).toMatch(/refused\.current = true;/);
    expect(attempt).toMatch(/returnToPoster\(\);/);
    expect(between("const returnToPoster = useCallback(", "const attemptPlay = useCallback(")).toMatch(
      /setAwaitingStart\(true\)/,
    );
  });

  it("the Play control plays even before the page has created the film", () => {
    expect(between("function toggle()", "useEffect(")).toMatch(
      /if \(!el\) \{\s*startByPerson\(\);\s*return;\s*\}/,
    );
  });

  it("runs a person's play() inside their click", () => {
    const start = between("function startByPerson()", "function toggle()");
    const flush = start.indexOf("flushSync(");
    expect(flush, "startByPerson must commit the video synchronously").toBeGreaterThan(-1);
    expect(start.indexOf("attemptPlay()")).toBeGreaterThan(flush);
    expect(start).not.toMatch(/useEffect|setTimeout|requestAnimationFrame/);
  });
});

describe("the poster is fetched eagerly, not discovered late", () => {
  it("is a static import rendered through next/image with priority", () => {
    expect(PLAYER).toMatch(/from "next\/image"/);
    expect(PLAYER).toMatch(/import posterImage from "@\/app\/_media\//);
    expect(PLAYER).toMatch(/\bpriority\b/);
    expect(PLAYER).not.toMatch(/loading="lazy"/);
  });

  it("declares intrinsic dimensions so the frame reserves its own space", () => {
    expect(PLAYER).toMatch(/aspectRatio/);
    expect(PLAYER).toMatch(/FILM\.width/);
    expect(PLAYER).toMatch(/FILM\.height/);
  });
});

describe("accessible without sight and without sound", () => {
  it("the film, its start button and its Pause control all carry a name", () => {
    expect(PLAYER).toMatch(/aria-label=\{FILM\.accessibleName\}/);
    expect(PLAYER).toMatch(/Play: \$\{FILM\.accessibleName\}/);
    expect(PLAYER).toMatch(/<span className="sr-only"> the product film<\/span>/);
    expect(FILM.accessibleName).toMatch(/25 seconds/);
    expect(FILM.accessibleName).toMatch(/silent/i);
  });

  it("ships the §12b card sequence as a real text equivalent", () => {
    expect(FILM.transcript).toHaveLength(7);
    expect(FILM.transcript[0]).toMatch(/Monday, Sep 14/);
    expect(FILM.transcript[6]).toMatch(/Pick up where you left off/);
    for (const card of FILM.transcript) expect(card.length).toBeGreaterThan(20);

    expect(PLAYER).toMatch(/FILM\.transcript\.map/);

    const at = PLAYER.indexOf("id={transcriptId}");
    expect(at, "transcript element not found").toBeGreaterThan(-1);
    const transcript = PLAYER.slice(at, PLAYER.indexOf("</div>", at));
    expect(transcript).toContain("sr-only");
    expect(transcript).not.toMatch(/\bhidden(=|\s|\/?>)/);
    expect(transcript).not.toMatch(/aria-hidden/);
    expect(transcript).not.toMatch(/display:\s*none/);
    expect((PLAYER.match(/aria-describedby=\{transcriptId\}/g) ?? []).length).toBe(2);
  });

  it("renders the demo-data disclosure in every state, once, under the picture", () => {
    expect((PLAYER.match(/POSITIONING\.demoDataLabel/g) ?? []).length).toBe(1);
    expect(PLAYER).toMatch(
      /<figcaption[^>]*>\s*\{POSITIONING\.demoDataLabel\}\s*<\/figcaption>\s*<\/figure>/,
    );
  });

  it("hands focus on: to Pause after a start, back to Play after a refusal", () => {
    expect(between("function startByPerson()", "function toggle()")).toMatch(
      /toggleRef\.current\?\.focus\(\)/,
    );
    expect(between("const returnToPoster = useCallback(", "const attemptPlay = useCallback(")).toMatch(
      /if \(hadFocus\) startRef\.current\?\.focus\(\)/,
    );
  });

  it("both controls are real buttons whose focus survives forced colours", () => {
    expect((PLAYER.match(/<button\s/g) ?? []).length).toBe(2);
    expect((PLAYER.match(/type="button"/g) ?? []).length).toBe(2);
    expect((PLAYER.match(/focus-visible:outline-2/g) ?? []).length).toBe(2);
    expect(PLAYER).not.toMatch(/outline-none/);
  });

  it("the Pause control meets the 44px touch floor in both dimensions", () => {
    const toggle = between("ref={toggleRef}", ">");
    expect(toggle).toMatch(/\bmin-h-11\b/);
    expect(toggle).toMatch(/\bmin-w-11\b/);
  });
});

describe("motion", () => {
  it("nothing animates but the film itself", () => {
    expect(PLAYER).not.toMatch(/animate-|@keyframes|\btransform\b/);
    expect(PLAYER).toMatch(/duration-\[var\(--hone-duration-ui\)\]/);
  });
});

describe("analytics stays inside the existing allowlist", () => {
  it("film_play marks a person pressing Play — never autoplay, never Pause", () => {
    expect(ANALYTICS_EVENTS.filmPlay).toBe("marketing:film_play");
    expect(PLAYER).toMatch(/data-event=\{ANALYTICS_EVENTS\.filmPlay\}/);
    expect(PLAYER).toMatch(/data-event=\{paused \? ANALYTICS_EVENTS\.filmPlay : undefined\}/);
  });

  it("the player wires up no analytics transport of its own", () => {
    expect(PLAYER).not.toMatch(/@vercel\/analytics/);
    expect(PLAYER).not.toMatch(/\btrack\(/);
    expect(PLAYER).not.toMatch(/\bgtag\b/);
    expect(PLAYER).not.toMatch(/\bfetch\(/);
    expect(PLAYER).not.toMatch(/navigator\.sendBeacon/);
  });

  it("carries no timing, completion or identity payload", () => {
    expect(PLAYER).not.toMatch(/currentTime/);
    expect(PLAYER).not.toMatch(/onTimeUpdate|onEnded|onProgress/);
  });
});

describe("the homepage consumes the film as section 1", () => {
  it("renders the player edge to edge on a phone, and its end card stays the film's own", () => {
    expect(PAGE).toMatch(/<ProductFilm\b/);
    expect(HOMEPAGE_CALL).toMatch(/\bbleed\b/);
    expect(PAGE).not.toMatch(/filmClosingLine/);
    expect(FILM.transcript.at(-1)).toMatch(/“Hone\. Pick up where you left off\. hone\.care”/);
  });
});

function middlewareMatchers(): string[] {
  const source = ts.createSourceFile(
    "middleware.ts",
    readFileSync(join(ROOT, "middleware.ts"), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ((ts.isIdentifier(node.name) && node.name.text === "matcher") ||
        (ts.isStringLiteral(node.name) && node.name.text === "matcher")) &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const el of node.initializer.elements) {
        found.push(
          ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)
            ? el.text
            : `<non-literal:${ts.SyntaxKind[el.kind]}>`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the film is reachable without a session, and nothing else is", () => {
  const entries = middlewareMatchers();
  const runsMiddleware = (p: string) =>
    entries.some((e) => new RegExp(`^${e}$`).test(p));

  it("the matcher was actually read", () => {
    expect(entries.length, "no middleware matcher entries found").toBeGreaterThan(0);
    for (const e of entries) expect(e).not.toMatch(/^<non-literal:/);
  });

  it("the film's exact URL bypasses the auth middleware", () => {
    expect(
      runsMiddleware(FILM.src),
      `${FILM.src} must NOT be matched by ANY middleware matcher entry`,
    ).toBe(false);
  });

  it("the exclusion is the exact file, never a /film prefix", () => {
    for (const guarded of [
      "/film",
      "/film/anything",
      "/film/private",
      `${FILM.src}/extra`,
      "/filmx/dashboard",
      "/xfilm/dashboard",
      FILM.src.toUpperCase(),
      "/film/some-other-clip.mp4",
      "/dashboard",
      "/clients",
    ]) {
      expect(
        runsMiddleware(guarded),
        `${guarded} MUST still run through the auth middleware`,
      ).toBe(true);
    }
  });

  it("does NOT exempt .mp4 as a whole extension class", () => {
    const images = "/x.png";
    expect(runsMiddleware(images), "image class is pre-existing").toBe(false);
    expect(runsMiddleware("/anywhere/else/video.mp4")).toBe(true);
  });
});
