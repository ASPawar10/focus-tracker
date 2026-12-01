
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

export default function FocusTracker() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [runtimeReady, setRuntimeReady] = useState(false);
  const [isModelReady, setIsModelReady] = useState(false);
  const [status, setStatus] = useState("Loading model...");
  const [error, setError] = useState("");

  const [latency, setLatency] = useState(0);
  const [averageLatency, setAverageLatency] = useState(0);
  const [inferenceCount, setInferenceCount] = useState(0);

  useEffect(() => {
    if (!isModelReady) return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;

    let totalLatency = 0;
    let count = 0;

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

        intervalId = setInterval(() => {
          if (
            cancelled ||
            video.paused ||
            video.readyState < 2 ||
            video.videoWidth === 0
          ) {
            return;
          }

          try {
            // Preserve existing image preprocessing.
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
            setError("");
          } catch (err) {
            console.error("Classification failed:", err);
            setError("Classification failed. Check console.");
          }
        }, 250);
      } catch (err) {
        stream?.getTracks().forEach((track) => track.stop());

        if (!cancelled) {
          console.error("Initialization failed:", err);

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

  const topPrediction = predictions.reduce<Prediction | null>(
    (best, current) =>
      !best || current.value > best.value ? current : best,
    null
  );

  return (
    <main className="flex min-h-screen flex-col items-center bg-white px-6 pt-10 font-sans text-black">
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

      <h1 className="text-3xl font-bold">Focus Tracker</h1>

      <p className="mt-2 text-sm text-gray-500">
        Privacy-preserving workstation monitoring
      </p>

      <p className="mt-4 text-sm font-medium text-green-700">
        {status}
      </p>

      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className="mt-5 h-72 w-72 rounded-lg border-2 border-gray-800 object-cover"
      />

      <canvas
        ref={canvasRef}
        width={96}
        height={96}
        className="hidden"
      />

      {error && (
        <p className="mt-4 text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="mt-6 w-full max-w-sm">
        <h2 className="text-center text-xl font-bold">
          Current state: {topPrediction?.label ?? "Waiting"}
        </h2>

        <div className="mt-5 space-y-4">
          {predictions.map((prediction) => (
            <div key={prediction.label}>
              <div className="mb-1 flex justify-between text-sm font-medium">
                <span>{prediction.label}</span>
                <span>
                  {(prediction.value * 100).toFixed(1)}%
                </span>
              </div>

              <div className="h-3 overflow-hidden rounded-full bg-gray-200">
                <div
                  className="h-full rounded-full bg-blue-600"
                  style={{
                    width: `${prediction.value * 100}%`,
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-8 w-full max-w-sm rounded-lg border border-gray-300 p-5">
        <h2 className="mb-4 font-bold">
          Inference Performance
        </h2>

        <div className="space-y-3 text-sm">
          <div className="flex justify-between">
            <span>Latest latency</span>
            <strong>{latency.toFixed(2)} ms</strong>
          </div>

          <div className="flex justify-between">
            <span>Average latency</span>
            <strong>{averageLatency.toFixed(2)} ms</strong>
          </div>

          <div className="flex justify-between">
            <span>Total inferences</span>
            <strong>{inferenceCount}</strong>
          </div>

          <div className="flex justify-between">
            <span>Sampling interval</span>
            <strong>250 ms</strong>
          </div>

          <div className="flex justify-between">
            <span>Proposal latency target</span>
            <strong>&lt; 50 ms</strong>
          </div>
        </div>
      </div>

      <p className="mb-8 mt-6 text-center text-xs text-gray-500">
        Webcam frames are processed locally on your device.
      </p>
    </main>
  );
}
