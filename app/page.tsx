"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Script from "next/script";

type Prediction = {
  label: string;
  value: number;
};

type Classifier = {
  init: () => Promise<void>;
  classify: (features: number[]) => {
    results: Prediction[];
  };
};

type ClassifierWindow = Window & {
  EdgeImpulseClassifier: new () => Classifier;
};

type FocusState =
  | "Focused"
  | "Distracted"
  | "Away"
  | "Uncertain";

type SessionTimes = Record<FocusState, number>;

type Session = {
  startedAt: number;
  times: SessionTimes;
  lastAt: number;
  lastState: FocusState;
  continuousSince: number;
  reminderShown: boolean;
};

type SavedSession = {
  id: string;
  startedAt: number;
  endedAt: number;
  times: SessionTimes;
  total: number;
  focusPercentage: number;
  reason: string;
};

type StateFilter = {
  candidate: FocusState;
  streak: number;
  stable: FocusState;
};

const CONFIDENCE_THRESHOLD = 0.8;
const REQUIRED_PREDICTIONS = 3;
const SAMPLE_INTERVAL = 250;

const DISTRACTION_LIMIT = 6000;
const ERGONOMIC_LIMIT = 60 * 60 * 1000;
const AWAY_LIMIT = 15 * 60 * 1000;

const STORAGE_KEY = "focus-tracker-sessions";

const STATES: FocusState[] = [
  "Focused",
  "Distracted",
  "Away",
  "Uncertain",
];

const STATE_COLORS: Record<FocusState, string> = {
  Focused: "#16a34a",
  Distracted: "#d97706",
  Away: "#64748b",
  Uncertain: "#94a3b8",
};

let classifierPromise: Promise<Classifier> | null = null;

function initializeClassifier(): Promise<Classifier> {
  if (!classifierPromise) {
    classifierPromise = (async () => {
      const classifier = new (
        window as unknown as ClassifierWindow
      ).EdgeImpulseClassifier();

      await classifier.init();
      return classifier;
    })().catch((error) => {
      classifierPromise = null;
      throw error;
    });
  }

  return classifierPromise;
}

function emptyTimes(): SessionTimes {
  return {
    Focused: 0,
    Distracted: 0,
    Away: 0,
    Uncertain: 0,
  };
}

function emptyFilter(): StateFilter {
  return {
    candidate: "Uncertain",
    streak: 0,
    stable: "Uncertain",
  };
}

function getTopPrediction(
  predictions: Prediction[]
): Prediction | null {
  return predictions.reduce<Prediction | null>(
    (best, current) =>
      !best || current.value > best.value
        ? current
        : best,
    null
  );
}

function filterPrediction(
  predictions: Prediction[],
  filter: StateFilter
): FocusState {
  const top = getTopPrediction(predictions);

  if (
    !top ||
    top.value < CONFIDENCE_THRESHOLD ||
    !["Focused", "Distracted", "Away"].includes(top.label)
  ) {
    Object.assign(filter, emptyFilter());
    return "Uncertain";
  }

  const candidate = top.label as FocusState;

  if (candidate === filter.candidate) {
    filter.streak += 1;
  } else {
    filter.candidate = candidate;
    filter.streak = 1;
  }

  if (filter.streak >= REQUIRED_PREDICTIONS) {
    filter.stable = candidate;
  } else if (candidate !== filter.stable) {
    filter.stable = "Uncertain";
  }

  return filter.stable;
}

function advanceSession(
  session: Session,
  now: number,
  nextState: FocusState
) {
  const elapsed = Math.max(0, now - session.lastAt);
  const longGap = elapsed > 1000;

  const previousState = longGap
    ? "Uncertain"
    : session.lastState;

  session.times[previousState] += elapsed;

  const stateChanged =
    longGap || nextState !== session.lastState;

  if (stateChanged) {
    session.continuousSince = now;
    session.reminderShown = false;
  }

  session.lastAt = now;
  session.lastState = nextState;

  return stateChanged;
}

function getTotal(times: SessionTimes): number {
  return Object.values(times).reduce(
    (sum, value) => sum + value,
    0
  );
}

function getFocusPercentage(times: SessionTimes): number {
  const total = getTotal(times);

  return total > 0
    ? (times.Focused / total) * 100
    : 0;
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remaining = seconds % 60;

  return [hours, minutes, remaining]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function isSavedSession(value: unknown): value is SavedSession {
  if (!value || typeof value !== "object") return false;

  const item = value as Partial<SavedSession>;

  return (
    typeof item.id === "string" &&
    typeof item.startedAt === "number" &&
    typeof item.endedAt === "number" &&
    typeof item.total === "number" &&
    typeof item.focusPercentage === "number" &&
    typeof item.reason === "string" &&
    !!item.times &&
    STATES.every(
      (state) =>
        typeof item.times?.[state] === "number" &&
        Number.isFinite(item.times[state]) &&
        item.times[state] >= 0
    )
  );
}

export default function FocusTracker() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const filterRef = useRef<StateFilter>(emptyFilter());
  const sessionRef = useRef<Session | null>(null);
  const historyRef = useRef<SavedSession[]>([]);

  const [predictions, setPredictions] =
    useState<Prediction[]>([]);

  const [stableState, setStableState] =
    useState<FocusState>("Uncertain");

  const [runtimeReady, setRuntimeReady] = useState(false);
  const [isModelReady, setIsModelReady] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);

  const [status, setStatus] = useState("Loading model...");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [storageWarning, setStorageWarning] = useState("");

  const [latency, setLatency] = useState(0);
  const [averageLatency, setAverageLatency] = useState(0);
  const [inferenceCount, setInferenceCount] = useState(0);

  const [sessionActive, setSessionActive] = useState(false);

  const [sessionTimes, setSessionTimes] =
    useState<SessionTimes>(emptyTimes());

  const [history, setHistory] =
    useState<SavedSession[]>([]);

  // Load completed sessions from browser storage.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);

      if (saved) {
        const parsed: unknown = JSON.parse(saved);

        if (Array.isArray(parsed)) {
          const sessions = parsed
            .filter(isSavedSession)
            .slice(0, 30);

          historyRef.current = sessions;
          setHistory(sessions);
        }
      }
    } catch {
      setStorageWarning("Unable to load local session history.");
    }
  }, []);

  function startSession() {
    if (sessionRef.current || !cameraReady) return;

    const now = performance.now();

    sessionRef.current = {
      startedAt: Date.now(),
      times: emptyTimes(),
      lastAt: now,
      lastState: "Uncertain",
      continuousSince: now,
      reminderShown: false,
    };

    setNotice("");
    setSessionTimes(emptyTimes());
    setSessionActive(true);
  }

  // Save a completed session.
  const finishSession = useCallback(
    (now: number, reason: string) => {
      const session = sessionRef.current;

      if (!session) return;

      advanceSession(session, now, "Uncertain");

      const times = { ...session.times };

      const record: SavedSession = {
        id: `${session.startedAt}-${Date.now()}`,
        startedAt: session.startedAt,
        endedAt: Date.now(),
        times,
        total: getTotal(times),
        focusPercentage: getFocusPercentage(times),
        reason,
      };

      const updatedHistory = [
        record,
        ...historyRef.current,
      ].slice(0, 30);

      historyRef.current = updatedHistory;

      setHistory(updatedHistory);
      setSessionTimes(times);

      sessionRef.current = null;
      setSessionActive(false);

      if (reason === "Automatic: away for 15 minutes") {
        setNotice(
          "Session automatically ended after 15 minutes away."
        );
      } else {
        setNotice("Session completed and recorded.");
      }

      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(updatedHistory)
        );

        setStorageWarning("");
      } catch {
        setStorageWarning(
          "Session recorded in memory, but local storage failed."
        );
      }
    },
    []
  );

  function clearHistory() {
    if (!window.confirm("Delete all saved session history?")) {
      return;
    }

    try {
      localStorage.removeItem(STORAGE_KEY);

      historyRef.current = [];
      setHistory([]);
      setStorageWarning("");
    } catch {
      setStorageWarning("Unable to clear local session history.");
    }
  }

  // Update session statistics and apply action policies.
  const updateSession = useCallback(
    (nextState: FocusState, now: number) => {
      const session = sessionRef.current;

      if (!session) return;

      const stateChanged = advanceSession(
        session,
        now,
        nextState
      );

      setSessionTimes({ ...session.times });

      if (stateChanged) {
        setNotice("");
      }

      const continuousTime =
        now - session.continuousSince;

      // Distraction reminder.
      if (
        nextState === "Distracted" &&
        continuousTime >= DISTRACTION_LIMIT &&
        !session.reminderShown
      ) {
        session.reminderShown = true;

        setNotice(
          "Phone distraction detected. Consider returning to your task."
        );
      }

      // Ergonomic reminder.
      if (
        nextState === "Focused" &&
        continuousTime >= ERGONOMIC_LIMIT &&
        !session.reminderShown
      ) {
        session.reminderShown = true;

        setNotice(
          "You have been at your workstation for 60 minutes. Consider taking a short break."
        );
      }

      // Automatic session termination.
      if (
        nextState === "Away" &&
        continuousTime >= AWAY_LIMIT
      ) {
        finishSession(
          now,
          "Automatic: away for 15 minutes"
        );
      }
    },
    [finishSession]
  );

  // Webcam acquisition and local model inference.
  useEffect(() => {
    if (!isModelReady) return;

    let cancelled = false;
    let stream: MediaStream | null = null;

    let intervalId: ReturnType<typeof setInterval> | null =
      null;

    let totalLatency = 0;
    let count = 0;
    let lastSampleAt = 0;

    filterRef.current = emptyFilter();

    const video = videoRef.current;
    const canvas = canvasRef.current;

    const startInference = async () => {
      try {
        const classifier = await initializeClassifier();

        if (cancelled) return;

        setStatus("Requesting camera access...");

        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user" },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        if (!video || !canvas) {
          throw new Error("Video or canvas unavailable.");
        }

        video.srcObject = stream;

        const ctx = canvas.getContext("2d", {
          willReadFrequently: true,
        });

        if (!ctx) {
          throw new Error("Canvas initialization failed.");
        }

        setStatus("Local inference active");
        setCameraReady(true);

        intervalId = setInterval(() => {
          if (cancelled) return;

          const sampleTime = performance.now();

          // Do not treat interrupted observations as continuous.
          if (
            lastSampleAt > 0 &&
            sampleTime - lastSampleAt > 1000
          ) {
            filterRef.current = emptyFilter();
          }

          lastSampleAt = sampleTime;

          if (
            video.paused ||
            video.readyState < 2 ||
            video.videoWidth === 0
          ) {
            filterRef.current = emptyFilter();
            setStableState("Uncertain");
            setPredictions([]);

            updateSession("Uncertain", performance.now());

            return;
          }

          try {
            // Preserve the existing working image preprocessing.
            ctx.drawImage(video, 0, 0, 96, 96);

            const imgData = ctx.getImageData(
              0, 0, 96, 96
            ).data;

            const features: number[] = [];

            for (let i = 0; i < imgData.length; i += 4) {
              features.push(
                (imgData[i] << 16) |
                  (imgData[i + 1] << 8) |
                  imgData[i + 2]
              );
            }

            // Measure classifier execution time.
            const startTime = performance.now();

            const result = classifier.classify(features);

            const elapsed = performance.now() - startTime;

            count += 1;
            totalLatency += elapsed;

            setPredictions(result.results);
            setLatency(elapsed);
            setAverageLatency(totalLatency / count);
            setInferenceCount(count);

            const nextState = filterPrediction(
              result.results,
              filterRef.current
            );

            setStableState(nextState);

            updateSession(nextState, performance.now());

            setError("");
          } catch (err) {
            console.error("Classification failed:", err);

            setError("Classification failed. Check console.");

            filterRef.current = emptyFilter();
            setStableState("Uncertain");
            setPredictions([]);

            updateSession("Uncertain", performance.now());
          }
        }, SAMPLE_INTERVAL);
      } catch (err) {
        stream?.getTracks().forEach((track) => track.stop());

        if (!cancelled) {
          console.error("Initialization failed:", err);

          setCameraReady(false);
          setStatus("Initialization failed");

          setError(
            err instanceof Error ? err.message : String(err)
          );
        }
      }
    };

    void startInference();

    return () => {
      cancelled = true;

      if (intervalId !== null) {
        clearInterval(intervalId);
      }

      stream?.getTracks().forEach((track) => track.stop());

      if (video && video.srcObject === stream) {
        video.srcObject = null;
      }
    };
  }, [isModelReady, updateSession]);

  const topPrediction = getTopPrediction(predictions);

  const totalSessionTime = getTotal(sessionTimes);

  const focusPercentage = getFocusPercentage(sessionTimes);

  return (
    <main className="min-h-screen bg-gray-50 px-6 py-10 font-sans text-black">
      <Script
        src="/edge-impulse-standalone.js"
        onReady={() => setRuntimeReady(true)}
        onError={() => setError("WASM runtime failed to load.")}
      />

      {runtimeReady && (
        <Script
          src="/run-impulse.js"
          onReady={() => setIsModelReady(true)}
          onError={() => setError("Classifier failed to load.")}
        />
      )}

      <div className="mx-auto max-w-5xl">

        <header className="mb-8 text-center">
          <h1 className="text-3xl font-bold">
            Focus Tracker
          </h1>

          <p className="mt-2 text-sm text-gray-500">
            Privacy-preserving workstation monitoring
          </p>

          <p className="mt-3 text-sm font-medium text-green-700">
            {status}
          </p>
        </header>

        {error && (
          <div className="mb-5 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-4"
          >
            <p className="font-semibold text-amber-900">
              Session Notification
            </p>

            <p className="mt-1 text-sm text-amber-800">
              {notice}
            </p>
          </div>
        )}

        <section className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-200 bg-white p-5">
          <div>
            <p className="text-sm text-gray-500">
              {sessionActive
                ? "Session in progress"
                : "Session inactive"}
            </p>

            <p className="mt-1 font-mono text-2xl font-bold">
              {formatDuration(totalSessionTime)}
            </p>
          </div>

          <div className="flex gap-3">
            <button
              onClick={startSession}
              disabled={sessionActive || !cameraReady}
              className="rounded-lg bg-green-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Start Session
            </button>

            <button
              onClick={() =>
                finishSession(performance.now(), "Manual")
              }
              disabled={!sessionActive}
              className="rounded-lg bg-gray-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-gray-900 disabled:cursor-not-allowed disabled:opacity-40"
            >
              End Session
            </button>
          </div>
        </section>

        <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          {STATES.map((state) => (
            <div
              key={state}
              className="rounded-xl border border-gray-200 bg-white p-5"
            >
              <p className="text-sm text-gray-500">
                {state}
              </p>

              <p
                className="mt-2 font-mono text-xl font-bold"
                style={{ color: STATE_COLORS[state] }}
              >
                {formatDuration(sessionTimes[state])}
              </p>
            </div>
          ))}
        </div>

        <div className="grid gap-6 md:grid-cols-2">

          <section className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="mb-4 font-semibold">
              Live Camera
            </h2>

            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className="aspect-video w-full rounded-lg bg-gray-900 object-cover"
            />

            <canvas
              ref={canvasRef}
              width={96}
              height={96}
              className="hidden"
            />

            <div className="mt-4 text-center">
              <p className="text-sm text-gray-500">
                Confirmed state
              </p>

              <p
                className="mt-1 text-2xl font-bold"
                style={{ color: STATE_COLORS[stableState] }}
              >
                {stableState}
              </p>
            </div>
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="mb-5 font-semibold">
              Live Model Predictions
            </h2>

            <div className="space-y-5">
              {predictions.map((prediction) => (
                <div key={prediction.label}>
                  <div className="mb-2 flex justify-between text-sm">
                    <span>{prediction.label}</span>

                    <strong>
                      {(prediction.value * 100).toFixed(1)}%
                    </strong>
                  </div>

                  <div className="h-3 overflow-hidden rounded-full bg-gray-200">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${prediction.value * 100}%`,
                        backgroundColor:
                          STATE_COLORS[
                            prediction.label as FocusState
                          ] ?? "#64748b",
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-6 space-y-3 border-t border-gray-200 pt-5 text-sm">
              <div className="flex justify-between">
                <span>Raw prediction</span>

                <strong>
                  {topPrediction?.label ?? "Waiting"}
                </strong>
              </div>

              <div className="flex justify-between">
                <span>Confidence threshold</span>
                <strong>80%</strong>
              </div>

              <div className="flex justify-between">
                <span>Debounce requirement</span>
                <strong>3 predictions</strong>
              </div>
            </div>
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="mb-5 font-semibold">
              Session Summary
            </h2>

            <p className="text-sm text-gray-500">
              Time classified as Focused
            </p>

            <p className="mt-2 text-3xl font-bold text-green-700">
              {focusPercentage.toFixed(1)}%
            </p>

            <div className="mt-5 flex h-4 overflow-hidden rounded-full bg-gray-200">
              {STATES.map((state) => (
                <div
                  key={state}
                  title={`${state}: ${formatDuration(
                    sessionTimes[state]
                  )}`}
                  style={{
                    width:
                      totalSessionTime > 0
                        ? `${
                            (sessionTimes[state] /
                              totalSessionTime) *
                            100
                          }%`
                        : "0%",
                    backgroundColor: STATE_COLORS[state],
                  }}
                />
              ))}
            </div>

            <div className="mt-4 flex flex-wrap gap-4">
              {STATES.map((state) => (
                <div
                  key={state}
                  className="flex items-center gap-2 text-xs"
                >
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{
                      backgroundColor: STATE_COLORS[state],
                    }}
                  />

                  {state}
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="mb-5 font-semibold">
              Inference Performance
            </h2>

            <div className="space-y-3 text-sm">
              {[
                ["Latest latency", `${latency.toFixed(2)} ms`],
                [
                  "Average latency",
                  `${averageLatency.toFixed(2)} ms`,
                ],
                ["Total inferences", inferenceCount],
                ["Sampling interval", `${SAMPLE_INTERVAL} ms`],
                ["Proposal latency target", "< 50 ms"],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex justify-between"
                >
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Automated action policies */}
        <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
          <h2 className="mb-4 font-semibold">
            Automated Session Policies
          </h2>

          <div className="grid gap-4 md:grid-cols-3">
            {[
              [
                "Distraction reminder",
                "6 seconds",
                "Suggest returning to the current task.",
              ],
              [
                "Ergonomic reminder",
                "60 minutes",
                "Recommend a short workstation break.",
              ],
              [
                "Automatic session ending",
                "15 minutes away",
                "End and record prolonged absence.",
              ],
            ].map(([title, duration, description]) => (
              <div
                key={title}
                className="rounded-lg border border-gray-200 p-4"
              >
                <p className="text-sm font-semibold">
                  {title}
                </p>

                <p className="mt-2 text-lg font-bold">
                  {duration}
                </p>

                <p className="mt-1 text-xs text-gray-500">
                  {description}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Completed session history */}
        <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">
                Session History
              </h2>

              <p className="mt-1 text-xs text-gray-500">
                Last 30 completed sessions, stored locally.
              </p>
            </div>

            <button
              onClick={clearHistory}
              disabled={history.length === 0}
              className="rounded-md border border-gray-300 px-3 py-2 text-xs font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-40"
            >
              Clear History
            </button>
          </div>

          {storageWarning && (
            <p className="mb-4 text-sm text-red-600">
              {storageWarning}
            </p>
          )}

          {history.length === 0 ? (
            <p className="py-5 text-center text-sm text-gray-500">
              No completed sessions yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full whitespace-nowrap text-left text-sm">
                <thead className="border-b border-gray-200 text-xs text-gray-500">
                  <tr>
                    {[
                      "Date",
                      "Duration",
                      "Focused",
                      "Distracted",
                      "Away",
                      "Uncertain",
                      "Focus %",
                      "End reason",
                    ].map((heading) => (
                      <th
                        key={heading}
                        className="px-3 py-3 font-medium"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody>
                  {history.map((session) => (
                    <tr
                      key={session.id}
                      className="border-b border-gray-100"
                    >
                      <td className="px-3 py-3 text-xs">
                        {new Date(
                          session.startedAt
                        ).toLocaleString()}
                      </td>

                      <td className="px-3 py-3 font-medium">
                        {formatDuration(session.total)}
                      </td>

                      {STATES.map((state) => (
                        <td
                          key={state}
                          className="px-3 py-3"
                          style={{
                            color: STATE_COLORS[state],
                          }}
                        >
                          {formatDuration(
                            session.times[state]
                          )}
                        </td>
                      ))}

                      <td className="px-3 py-3 font-semibold text-green-700">
                        {session.focusPercentage.toFixed(1)}%
                      </td>

                      <td className="px-3 py-3 text-xs text-gray-500">
                        {session.reason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <footer className="mt-8 space-y-1 text-center text-xs text-gray-500">
          <p>
            Webcam frames are processed locally.
            No raw images are saved by this application.
          </p>

          <p>
            Only completed session statistics are stored
            in your browser.
          </p>

          <p>
            Ending a session stops tracking.
            Live camera inference remains active.
          </p>

          <p>
            Predictions represent observable workstation
            behavior, not actual cognitive attention.
          </p>
        </footer>
      </div>
    </main>
  );
}