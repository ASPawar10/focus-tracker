
"use client";

import { useEffect, useRef, useState } from "react";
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
  times: SessionTimes;
  lastAt: number;
  lastState: FocusState;
};

type StateFilter = {
  candidate: FocusState;
  streak: number;
  stable: FocusState;
};

const CONFIDENCE_THRESHOLD = 0.8;
const REQUIRED_PREDICTIONS = 3;
const SAMPLE_INTERVAL = 250;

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
        window as ClassifierWindow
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

  // Long gaps cannot be reliably classified.
  const previousState =
    elapsed > 1000 ? "Uncertain" : session.lastState;

  session.times[previousState] += elapsed;
  session.lastAt = now;
  session.lastState = nextState;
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

export default function FocusTracker() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const filterRef = useRef<StateFilter>(emptyFilter());
  const sessionRef = useRef<Session | null>(null);

  const [predictions, setPredictions] =
    useState<Prediction[]>([]);

  const [stableState, setStableState] =
    useState<FocusState>("Uncertain");

  const [runtimeReady, setRuntimeReady] = useState(false);
  const [isModelReady, setIsModelReady] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);

  const [status, setStatus] = useState("Loading model...");
  const [error, setError] = useState("");

  const [latency, setLatency] = useState(0);
  const [averageLatency, setAverageLatency] = useState(0);
  const [inferenceCount, setInferenceCount] = useState(0);

  const [sessionActive, setSessionActive] = useState(false);
  const [sessionTimes, setSessionTimes] =
    useState<SessionTimes>(emptyTimes());

  function startSession() {
    if (sessionRef.current || !cameraReady) return;

    sessionRef.current = {
      times: emptyTimes(),
      lastAt: performance.now(),
      lastState: "Uncertain",
    };

    setSessionTimes(emptyTimes());
    setSessionActive(true);
  }

  function endSession() {
    const session = sessionRef.current;

    if (!session) return;

    advanceSession(
      session,
      performance.now(),
      "Uncertain"
    );

    setSessionTimes({ ...session.times });

    sessionRef.current = null;
    setSessionActive(false);
  }

  useEffect(() => {
    if (!isModelReady) return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let intervalId: ReturnType<typeof setInterval> | null =
      null;

    let totalLatency = 0;
    let count = 0;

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

          if (
            video.paused ||
            video.readyState < 2 ||
            video.videoWidth === 0
          ) {
            filterRef.current = emptyFilter();
            setStableState("Uncertain");

            if (sessionRef.current) {
              advanceSession(
                sessionRef.current,
                performance.now(),
                "Uncertain"
              );

              setSessionTimes({
                ...sessionRef.current.times,
              });
            }

            return;
          }

          try {
            // Preserve the working model input format.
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

            // Apply confidence filtering and debouncing.
            const nextState = filterPrediction(
              result.results,
              filterRef.current
            );

            setStableState(nextState);

            // Accumulate session time.
            if (sessionRef.current) {
              advanceSession(
                sessionRef.current,
                performance.now(),
                nextState
              );

              setSessionTimes({
                ...sessionRef.current.times,
              });
            }

            setError("");
          } catch (err) {
            console.error("Classification failed:", err);
            setError("Classification failed. Check console.");

            filterRef.current = emptyFilter();
            setStableState("Uncertain");

            if (sessionRef.current) {
              advanceSession(
                sessionRef.current,
                performance.now(),
                "Uncertain"
              );

              setSessionTimes({
                ...sessionRef.current.times,
              });
            }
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
  }, [isModelReady]);

  const topPrediction = getTopPrediction(predictions);

  const totalSessionTime = Object.values(sessionTimes).reduce(
    (sum, value) => sum + value,
    0
  );

  const focusPercentage =
    totalSessionTime > 0
      ? (sessionTimes.Focused / totalSessionTime) * 100
      : 0;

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

        <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-200 bg-white p-5">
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
              onClick={endSession}
              disabled={!sessionActive}
              className="rounded-lg bg-gray-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-gray-900 disabled:cursor-not-allowed disabled:opacity-40"
            >
              End Session
            </button>
          </div>
        </div>

        <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          {(
            ["Focused", "Distracted", "Away", "Uncertain"] as
              FocusState[]
          ).map((state) => (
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
              {(
                ["Focused", "Distracted", "Away", "Uncertain"] as
                  FocusState[]
              ).map((state) => (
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
              {(
                ["Focused", "Distracted", "Away", "Uncertain"] as
                  FocusState[]
              ).map((state) => (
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

        <footer className="mt-8 space-y-1 text-center text-xs text-gray-500">
          <p>
            Webcam frames are processed locally on your device.
          </p>

          <p>
            Ending a session stops time tracking.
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
