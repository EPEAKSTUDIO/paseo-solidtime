/**
 * Is the person here, and which workspace are they looking at? One heartbeat per device.
 *
 * Every visible agent tab mounts a pill, and each pill registers its workspace here. One timer
 * sends a beat every BEAT_SECONDS for the pill mounted most recently (switching workspace mounts a
 * new pill), and only while the app is in front and was used recently:
 * - web and desktop: the page is visible, and a key, click, scroll or pointer move happened within
 *   `idleMinutes`;
 * - iOS and Android: the app is active (no input signal there; the OS backgrounds it quickly).
 *
 * Leaving (the tab unmounts, the app goes to the background, the page is hidden) is reported at
 * once, so the stretch ends then and not a beat later: on a phone a look can last seconds.
 */
import { AppState, Platform } from "react-native";
import { BEAT_SECONDS } from "../shared/contracts";

type ClientPlatform = "web" | "ios" | "android";
type Beat = (input: { workspaceId: string; agentId: string | null; clientId: string; platform: ClientPlatform }) => Promise<unknown>;
type Leave = (input: { workspaceId: string; clientId: string; agoMs: number }) => Promise<unknown>;

interface Watcher {
  token: number;
  workspaceId: string;
  agentId: string;
  beat: Beat;
  leave: Leave;
}

// This plugin typechecks without the DOM library. Declare only what this module uses.
declare const document:
  | {
      visibilityState: string;
      addEventListener(type: string, listener: () => void, options?: { passive?: boolean; capture?: boolean }): void;
    }
  | undefined;

const INPUT_EVENTS = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart", "scroll"];

let watchers: Watcher[] = [];
let counter = 0;
let lastInput = Date.now();
let appActive = AppState.currentState === "active" || AppState.currentState == null;
let idleMs = 5 * 60 * 1000;
let timer: ReturnType<typeof setInterval> | null = null;
let listening = false;
/** Leaves waiting to see whether another tab of the same workspace shows up (agent tab switch). */
const pendingLeaves = new Map<string, ReturnType<typeof setTimeout>>();
const LEAVE_DELAY_MS = 2000;
const platform: ClientPlatform = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "web";
const clientId = `${platform}-${Math.random().toString(36).slice(2, 10)}`;

/** Tells the daemon the person left the workspace on screen. */
function leaveCurrent(): void {
  const current = watchers[watchers.length - 1];
  if (current) void current.leave({ workspaceId: current.workspaceId, clientId, agoMs: 0 }).catch(() => {});
}

function listen(): void {
  if (listening) return;
  listening = true;
  if (Platform.OS === "web" && typeof document !== "undefined") {
    const touch = () => {
      lastInput = Date.now();
    };
    for (const type of INPUT_EVENTS) document.addEventListener(type, touch, { passive: true, capture: true });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        lastInput = Date.now();
        send();
      } else {
        leaveCurrent();
      }
    });
  }
  AppState.addEventListener("change", (state) => {
    const wasActive = appActive;
    appActive = state === "active";
    if (appActive && !wasActive) {
      lastInput = Date.now();
      send();
    } else if (!appActive && wasActive && Platform.OS !== "web") {
      leaveCurrent();
    }
  });
}

function present(): boolean {
  if (Platform.OS === "web") {
    const visible = typeof document === "undefined" || document.visibilityState === "visible";
    return visible && Date.now() - lastInput < idleMs;
  }
  return appActive;
}

function send(): void {
  const current = watchers[watchers.length - 1];
  if (!current || !present()) return;
  void current.beat({ workspaceId: current.workspaceId, agentId: current.agentId, clientId, platform }).catch(() => {});
}

export function setIdleMinutes(minutes: number): void {
  idleMs = Math.max(1, minutes) * 60 * 1000;
}

/** Registers a visible agent tab. Returns the unregister function. */
export function watch(workspaceId: string, agentId: string, beat: Beat, leave: Leave): () => void {
  listen();
  counter += 1;
  const watcher: Watcher = { token: counter, workspaceId, agentId, beat, leave };
  watchers.push(watcher);
  const pending = pendingLeaves.get(workspaceId);
  if (pending) {
    clearTimeout(pending);
    pendingLeaves.delete(workspaceId);
  }
  // A switch counts at once, not at the next tick.
  send();
  if (!timer) timer = setInterval(send, BEAT_SECONDS * 1000);
  return () => {
    watchers = watchers.filter((w) => w.token !== watcher.token);
    // Another visible tab of the same workspace keeps the stretch going, including one that
    // mounts right after this one unmounts (switching agent tabs).
    if (!watchers.some((w) => w.workspaceId === workspaceId) && !pendingLeaves.has(workspaceId)) {
      const leftAt = Date.now();
      pendingLeaves.set(
        workspaceId,
        setTimeout(() => {
          pendingLeaves.delete(workspaceId);
          if (!watchers.some((w) => w.workspaceId === workspaceId)) {
            // The stretch ends when the tab went away, not after the wait.
            void leave({ workspaceId, clientId, agoMs: Date.now() - leftAt }).catch(() => {});
          }
        }, LEAVE_DELAY_MS),
      );
    }
    if (watchers.length === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}
