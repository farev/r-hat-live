import React, { useState, useRef, useCallback, useEffect } from 'react';
import { VideoFeed } from './components/VideoFeed';
import { Controls } from './components/Controls';
import { TranscriptionPanel } from './components/TranscriptionPanel';
import { ImageOverlay } from './components/ImageOverlay';
import { YouTubePlayer } from './components/YouTubePlayer';
import { ChecklistPanel } from './components/ChecklistPanel';
import { TimerDisplay } from './components/TimerDisplay';
import { startSession, stopSession } from './services/geminiService';
import { Sender, TranscriptionEntry, AIState, TrackedObject } from './types';
import { DisplayedImage, YouTubeVideo, ChecklistItem, ChecklistUpdateArgs } from './types/tools';
import { highlightObject, updateTrackers, clearAllTrackers, removeTracker, canvasToBase64 } from './services/trackingService';
import { fetchImage } from './services/imageService';

type Status = 'IDLE' | 'CONNECTING' | 'ACTIVE' | 'ERROR';

export default function App() {
  const [status, setStatus] = useState<Status>('IDLE');
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const [transcriptions, setTranscriptions] = useState<TranscriptionEntry[]>([]);
  const [statusMessage, setStatusMessage] = useState('Click the mic to start');
  const [aiState, setAiState] = useState<AIState>('idle');
  const [trackedObjects, setTrackedObjects] = useState<TrackedObject[]>([]);
  const [displayedImages, setDisplayedImages] = useState<DisplayedImage[]>([]);
  const [currentVideo, setCurrentVideo] = useState<YouTubeVideo | null>(null);
  const [checklist, setChecklist] = useState<{ title?: string; items: ChecklistItem[] }>({
    title: undefined,
    items: [],
  });
  const [activeTimer, setActiveTimer] = useState<{ targetTimestamp: number; durationSeconds: number } | null>(null);
  const [timerRemainingSeconds, setTimerRemainingSeconds] = useState(0);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const trackingIntervalRef = useRef<number | null>(null);
  const checklistIdRef = useRef(0);
  const imageTimeoutsRef = useRef<Record<string, number>>({});
  const videoDismissTimeoutRef = useRef<number | null>(null);

  const updateStatus = useCallback((message: string, statusOverride?: Status) => {
    setStatusMessage(message);
    if(statusOverride) setStatus(statusOverride);
  }, [checklistIdRef]);

  const addTranscriptionEntry = useCallback((entry: TranscriptionEntry) => {
    setTranscriptions(prev => [...prev, entry]);
  }, []);

  const startTrackingLoop = useCallback(() => {
    if (trackingIntervalRef.current) return;

    console.log('[TRACKING] Starting tracking loop at 10 FPS');

    trackingIntervalRef.current = window.setInterval(async () => {
      if (!canvasRef.current || !videoRef.current) {
        return;
      }

      try {
        // Capture current frame
        const canvas = canvasRef.current;
        const video = videoRef.current;

        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);
        const imageBase64 = canvasToBase64(canvas);

        // Update all trackers (use functional update to get latest state)
        setTrackedObjects(prev => {
          if (prev.length === 0) return prev;

          // Get current tracker IDs
          const trackerIds = prev.map(obj => obj.tracker_id);

          // Call update API
          updateTrackers(imageBase64, trackerIds)
            .then(updates => {
              console.log('[TRACKING] Received updates for', Object.keys(updates).length, 'trackers');

              // Update state with new positions
              setTrackedObjects(current =>
                current.map(obj => {
                  const update = updates[obj.tracker_id];
                  if (update) {
                    console.log(`[TRACKING] Updated ${obj.tracker_id}: bbox=${JSON.stringify(update.bbox)}, status=${update.status}`);
                    return {
                      ...obj,
                      bbox: update.bbox,
                      confidence: update.confidence,
                      status: update.status,
                    };
                  }
                  return obj;
                }).filter(obj => obj.status === 'tracking') // Remove lost objects
              );
            })
            .catch(error => {
              console.error('[TRACKING] Update error:', error);
            });

          return prev; // Return unchanged for this update
        });
      } catch (error) {
        console.error('[TRACKING] Tracking loop error:', error);
      }
    }, 50); // Update at ~20 FPS (increased from 100ms/10fps to 50ms/20fps)
  }, []); // Empty deps - only create once

  const handleHighlightObject = useCallback(async (objectName: string, trackingDurationSeconds?: number) => {
    if (!canvasRef.current || !videoRef.current) {
      throw new Error('Video or canvas not ready');
    }

    // Capture current frame
    const canvas = canvasRef.current;
    const video = videoRef.current;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context not available');

    ctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);
    const imageBase64 = canvasToBase64(canvas);

    // Call backend to detect and track object
    const response = await highlightObject(imageBase64, objectName);
    const trackerId = response.tracker_id;

    // Add new tracked object to state
    const newTrackedObject: TrackedObject = {
      tracker_id: trackerId,
      bbox: response.bbox,
      label: response.label,
      confidence: response.confidence,
      status: 'tracking',
    };

    setTrackedObjects(prev => [...prev, newTrackedObject]);

    // Schedule tracker removal if a duration is provided
    if (trackingDurationSeconds && trackingDurationSeconds > 0) {
      const durationMs = Math.round(trackingDurationSeconds * 1000);
      window.setTimeout(async () => {
        try {
          await removeTracker(trackerId);
        } catch (error) {
          console.error(`[TRACKING] Failed to remove tracker ${trackerId}:`, error);
        } finally {
          setTrackedObjects(current => current.filter(obj => obj.tracker_id !== trackerId));
        }
      }, durationMs);
    }

    // Start tracking loop if not already running
    if (!trackingIntervalRef.current) {
      startTrackingLoop();
    }
  }, [startTrackingLoop]);

  const handleDisplayImage = useCallback(async (query: string, displayDurationSeconds?: number) => {
    try {
      const imageData = await fetchImage(query);

      const normalizedDuration = typeof displayDurationSeconds === 'number' && displayDurationSeconds > 0
        ? Math.round(displayDurationSeconds)
        : undefined;
      const id = `img-${Date.now()}`;

      const newImage: DisplayedImage = {
        id,
        ...imageData,
        displayDurationSeconds: normalizedDuration,
      };

      setDisplayedImages(prev => [...prev, newImage]);

      if (normalizedDuration) {
        const timeoutId = window.setTimeout(() => {
          setDisplayedImages(prev => prev.filter(img => img.id !== id));
          delete imageTimeoutsRef.current[id];
        }, normalizedDuration * 1000);

        imageTimeoutsRef.current[id] = timeoutId;
      }
    } catch (error) {
      console.error('Display image error:', error);
      throw error;
    }
  }, [imageTimeoutsRef]);

  const handleClearImage = useCallback((id: string) => {
    setDisplayedImages(prev => prev.filter(img => img.id !== id));

    const timeoutId = imageTimeoutsRef.current[id];
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
      delete imageTimeoutsRef.current[id];
    }
  }, [imageTimeoutsRef]);

  const refreshVideoDevices = useCallback(async (): Promise<MediaDeviceInfo[]> => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) {
        return [];
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter(device => device.kind === 'videoinput');
      setVideoDevices(videoInputs);
      setSelectedVideoDeviceId(prev => {
        if (prev && videoInputs.some(device => device.deviceId === prev)) {
          return prev;
        }
        const preferred = videoInputs.find(device =>
          /back|rear|environment/i.test(device.label)
        );
        return preferred?.deviceId ?? videoInputs[0]?.deviceId ?? null;
      });
      return videoInputs;
    } catch (error) {
      console.error('Failed to enumerate media devices:', error);
      return [];
    }
  }, []);

  const handleSelectVideoDevice = useCallback((deviceId: string | null) => {
    setSelectedVideoDeviceId(prev => (prev === deviceId ? prev : deviceId));
  }, []);

  const handlePlayYouTubeVideo = useCallback((video: YouTubeVideo) => {
    const safeStart = Number.isFinite(video.start_time) && video.start_time >= 0
      ? Math.floor(video.start_time)
      : 0;

    const normalizedDuration = typeof video.displayDurationSeconds === 'number' && video.displayDurationSeconds > 0
      ? Math.round(video.displayDurationSeconds)
      : undefined;

    if (videoDismissTimeoutRef.current !== null) {
      window.clearTimeout(videoDismissTimeoutRef.current);
      videoDismissTimeoutRef.current = null;
    }

    const nextVideo: YouTubeVideo = {
      ...video,
      start_time: safeStart,
      displayDurationSeconds: normalizedDuration,
    };

    setCurrentVideo(nextVideo);

    if (normalizedDuration) {
      videoDismissTimeoutRef.current = window.setTimeout(() => {
        setCurrentVideo(null);
        videoDismissTimeoutRef.current = null;
      }, normalizedDuration * 1000);
    }
  }, [videoDismissTimeoutRef]);

  const handleClearVideo = useCallback(() => {
    if (videoDismissTimeoutRef.current !== null) {
      window.clearTimeout(videoDismissTimeoutRef.current);
      videoDismissTimeoutRef.current = null;
    }
    setCurrentVideo(null);
  }, [videoDismissTimeoutRef]);

  const handleUpdateChecklist = useCallback((update: ChecklistUpdateArgs) => {
    setChecklist(prev => {
      if (update.clear) {
        return { title: undefined, items: [] };
      }

      const normalizedTitle = typeof update.title === 'string'
        ? (update.title.trim().length > 0 ? update.title.trim() : undefined)
        : prev.title;

      const applyStatusChange = (
        items: ChecklistItem[],
        targets: string[] | undefined,
        mode: 'complete' | 'incomplete' | 'toggle'
      ): ChecklistItem[] => {
        if (!targets || targets.length === 0) return items;

        const idTargets = new Set<string>();
        const labelTargets = new Set<string>();

        targets.forEach(raw => {
          const trimmed = raw.trim();
          if (!trimmed) return;
          idTargets.add(trimmed);
          labelTargets.add(trimmed.toLowerCase());
        });

        if (idTargets.size === 0 && labelTargets.size === 0) {
          return items;
        }

        return items.map(item => {
          const labelKey = item.label.trim().toLowerCase();
          const matches = idTargets.has(item.id) || labelTargets.has(labelKey);
          if (!matches) {
            return item;
          }

          if (mode === 'toggle') {
            return { ...item, completed: !item.completed };
          }

          return { ...item, completed: mode === 'complete' };
        });
      };

      let nextItems: ChecklistItem[];

      if (update.items) {
        const trimmedItems = update.items
          .map(item => ({
            ...item,
            label: item.label.trim(),
          }))
          .filter(item => item.label.length > 0);

        if (trimmedItems.length === 0) {
          return { title: normalizedTitle, items: [] };
        }

        const previousById = new Map(prev.items.map(item => [item.id, item]));
        const previousByLabel = new Map(prev.items.map(item => [item.label.toLowerCase(), item]));

        nextItems = trimmedItems.map((item, index) => {
          const candidateId = item.id?.trim();
          let resolvedId = candidateId && candidateId.length > 0 ? candidateId : undefined;

          if (!resolvedId) {
            const existingByLabel = previousByLabel.get(item.label.toLowerCase());
            resolvedId = existingByLabel?.id;
          }

          if (!resolvedId) {
            checklistIdRef.current += 1;
            resolvedId = `checklist-${Date.now()}-${checklistIdRef.current}-${index}`;
          }

          const previous = previousById.get(resolvedId) ?? previousByLabel.get(item.label.toLowerCase());

          return {
            id: resolvedId,
            label: item.label,
            completed: typeof item.completed === 'boolean' ? item.completed : previous?.completed ?? false,
          };
        });
      } else {
        nextItems = prev.items.map(item => ({ ...item }));
      }

      nextItems = applyStatusChange(nextItems, update.completedItems, 'complete');
      nextItems = applyStatusChange(nextItems, update.incompleteItems, 'incomplete');
      nextItems = applyStatusChange(nextItems, update.toggleItems, 'toggle');

      return {
        title: normalizedTitle,
        items: nextItems,
      };
    });
  }, []);

  const handleToggleChecklistItem = useCallback((itemId: string) => {
    setChecklist(prev => ({
      ...prev,
      items: prev.items.map(item =>
        item.id === itemId ? { ...item, completed: !item.completed } : item
      ),
    }));
  }, []);

  const handleClearChecklist = useCallback(() => {
    setChecklist({ title: undefined, items: [] });
  }, []);

  const cancelTimer = useCallback(() => {
    setActiveTimer(null);
    setTimerRemainingSeconds(0);
  }, []);

  const handleStartTimer = useCallback((timeSeconds: number) => {
    const normalizedSeconds = Math.max(1, Math.round(timeSeconds));
    const now = Date.now();

    setActiveTimer({
      targetTimestamp: now + normalizedSeconds * 1000,
      durationSeconds: normalizedSeconds,
    });
    setTimerRemainingSeconds(normalizedSeconds);
  }, []);

  useEffect(() => {
    refreshVideoDevices();

    const handleDeviceChange = () => {
      refreshVideoDevices();
    };

    if (navigator.mediaDevices && 'addEventListener' in navigator.mediaDevices) {
      navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
      return () => {
        navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
      };
    }

    return undefined;
  }, [refreshVideoDevices]);

  useEffect(() => {
    // Stop tracking loop if no objects
    if (trackedObjects.length === 0 && trackingIntervalRef.current) {
      clearInterval(trackingIntervalRef.current);
      trackingIntervalRef.current = null;
    }
  }, [trackedObjects]);

  useEffect(() => {
    if (!activeTimer) {
      setTimerRemainingSeconds(0);
      return;
    }

    const updateRemaining = () => {
      const remainingMs = activeTimer.targetTimestamp - Date.now();
      const remaining = Math.max(0, Math.ceil(remainingMs / 1000));
      setTimerRemainingSeconds(remaining);

      if (remaining <= 0) {
        cancelTimer();
      }
    };

    updateRemaining();
    const intervalId = window.setInterval(updateRemaining, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [activeTimer, cancelTimer]);

  useEffect(() => {
    return () => {
      // Cleanup on unmount
      if (mediaStream) {
        mediaStream.getTracks().forEach(track => track.stop());
      }
      Object.keys(imageTimeoutsRef.current).forEach(id => {
        window.clearTimeout(imageTimeoutsRef.current[id]);
        delete imageTimeoutsRef.current[id];
      });
      if (videoDismissTimeoutRef.current !== null) {
        window.clearTimeout(videoDismissTimeoutRef.current);
        videoDismissTimeoutRef.current = null;
      }
      stopSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaStream]);

  const handleStart = async () => {
    setStatus('CONNECTING');
    updateStatus('Requesting permissions...');
    setTranscriptions([{
      sender: Sender.System,
      text: "Starting session... Please grant camera and microphone access.",
      timestamp: Date.now()
    }]);

    try {
      console.log('🔍 Starting media device enumeration...');

      const availableVideoDevices = await refreshVideoDevices();
      console.log('📹 Available video devices:', availableVideoDevices);

      console.log('🎤 Requesting audio permission...');
      let audioStream;
      try {
        // Try different audio constraints for Linux compatibility
        audioStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            sampleRate: 16000
          }
        });
        console.log('✅ Audio permission granted', audioStream.getAudioTracks());
      } catch (audioError) {
        console.error('❌ Audio permission failed:', audioError);
        // Fallback to basic audio request
        try {
          audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          console.log('✅ Audio permission granted (fallback)', audioStream.getAudioTracks());
        } catch (fallbackError) {
          console.error('❌ Audio fallback failed:', fallbackError);
          throw new Error(`Audio access failed: ${audioError.message}`);
        }
      }

      console.log('📹 Requesting video permission...');
      const currentVideoDeviceId = selectedVideoDeviceId;
      const baseVideoConstraints: MediaTrackConstraints = {
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30 }
      };
      const preferredVideoConstraints: MediaTrackConstraints = currentVideoDeviceId
        ? { ...baseVideoConstraints, deviceId: { exact: currentVideoDeviceId } }
        : { ...baseVideoConstraints, facingMode: { ideal: 'environment' } };

      let videoStream;
      try {
        videoStream = await navigator.mediaDevices.getUserMedia({
          video: preferredVideoConstraints
        });
        console.log('✅ Video permission granted', videoStream.getVideoTracks());
      } catch (videoError) {
        console.error('❌ Video permission failed:', videoError);
        const fallbackVideoConstraints: MediaTrackConstraints = currentVideoDeviceId
          ? { ...baseVideoConstraints, facingMode: { ideal: 'environment' } }
          : { ...baseVideoConstraints };
        try {
          videoStream = await navigator.mediaDevices.getUserMedia({
            video: fallbackVideoConstraints
          });
          console.log('✅ Video permission granted (fallback)', videoStream.getVideoTracks());
        } catch (fallbackError) {
          console.error('❌ Video fallback failed:', fallbackError);
          try {
            videoStream = await navigator.mediaDevices.getUserMedia({ video: true });
            console.log('✅ Video permission granted (basic fallback)', videoStream.getVideoTracks());
          } catch (basicError) {
            console.error('❌ Video basic fallback failed:', basicError);
            const errorMessage =
              basicError instanceof Error
                ? basicError.message
                : videoError instanceof Error
                  ? videoError.message
                  : 'Unknown error';
            throw new Error(`Video access failed: ${errorMessage}`);
          }
        }
      }

      await refreshVideoDevices();

      // Combine the streams
      const combinedStream = new MediaStream([
        ...audioStream.getAudioTracks(),
        ...videoStream.getVideoTracks()
      ]);

      console.log('🔗 Combined stream created:', combinedStream.getTracks());
      setMediaStream(combinedStream);
      updateStatus('Permissions granted. Connecting to Gemini...');

      if (videoRef.current && canvasRef.current) {
        await startSession(
          videoRef.current,
          canvasRef.current,
          addTranscriptionEntry,
          (msg) => updateStatus(msg, 'ACTIVE'),
          setAiState,
          handleHighlightObject,
          handleDisplayImage,
          handlePlayYouTubeVideo,
          handleUpdateChecklist,
          handleStartTimer
        );
      }
    } catch (error) {
      console.error("❌ Failed to get media devices.", error);
      updateStatus(`Permission denied: ${error.message}`, 'ERROR');
       setTranscriptions(prev => [...prev, {
          sender: Sender.System,
          text: `Could not access camera and microphone: ${error.message}. Please check your browser settings and refresh.`,
          timestamp: Date.now()
        }]);
      setStatus('ERROR');
    }
  };

  const handleStop = async () => {
    stopSession();
    handleClearVideo();
    cancelTimer();

    // Stop tracking loop
    if (trackingIntervalRef.current) {
      clearInterval(trackingIntervalRef.current);
      trackingIntervalRef.current = null;
    }

    // Clear all trackers from backend
    try {
      await clearAllTrackers();
    } catch (error) {
      console.error('Failed to clear trackers:', error);
    }

    if (mediaStream) {
      mediaStream.getTracks().forEach(track => track.stop());
      setMediaStream(null);
    }

    setStatus('IDLE');
    setAiState('idle');
    setTrackedObjects([]);
    Object.keys(imageTimeoutsRef.current).forEach(id => {
      window.clearTimeout(imageTimeoutsRef.current[id]);
      delete imageTimeoutsRef.current[id];
    });
    setDisplayedImages([]);
    setChecklist({ title: undefined, items: [] });
    updateStatus('Session ended. Click the mic to start again.');
    setTranscriptions(prev => [...prev, {
      sender: Sender.System,
      text: "Session ended.",
      timestamp: Date.now()
    }]);
  };

  return (
    <div className="relative h-screen w-full overflow-hidden font-sans hud-safe">
      <VideoFeed
        mediaStream={mediaStream}
        videoRef={videoRef}
        trackedObjects={trackedObjects}
        variant="background"
      />

      <div className="absolute inset-0 bg-black/30 z-10 pointer-events-none" aria-hidden />

      {/* Timer Overlay */}
      {activeTimer && timerRemainingSeconds > 0 && (
        <div className="absolute top-28 left-1/2 -translate-x-1/2 z-40 pointer-events-auto">
          <TimerDisplay
            remainingSeconds={timerRemainingSeconds}
            durationSeconds={activeTimer.durationSeconds}
            onCancel={cancelTimer}
          />
        </div>
      )}

      {/* Image Overlay */}
      <ImageOverlay
        images={displayedImages}
        onClose={handleClearImage}
      />

      {/* Controls Panel - positioned absolutely to match checklist */}
      <div className="absolute top-6 right-8 z-30 pointer-events-auto">
        <div className="hud-glass rounded-2xl border border-white/10 bg-black/60 backdrop-blur-md">
          <Controls
            status={status}
            aiState={aiState}
            onStart={handleStart}
            onStop={handleStop}
            videoDevices={videoDevices}
            selectedVideoDeviceId={selectedVideoDeviceId}
            onSelectVideoDevice={handleSelectVideoDevice}
          />
          <div className="px-6 pb-4 text-center text-xs text-[color:var(--hud-subtle)]">
            {statusMessage}
          </div>
        </div>
      </div>

      {!!checklist.items.length && (
        <div className="absolute top-120 right-8 w-72 z-30 pointer-events-auto">
          <ChecklistPanel
            title={checklist.title}
            items={checklist.items}
            onToggle={handleToggleChecklistItem}
            onClear={handleClearChecklist}
          />
        </div>
      )}

      <div className="relative z-20 flex flex-col h-full">
        <header className="flex justify-between items-start pt-2 px-6 pb-6 flex-shrink-0">
          <div className="flex-1" />

          <div
            className="hud-glass rounded-xl p-4 hud-transition relative flex-shrink-0 flex items-center justify-center"
            style={{
              transform: 'translateZ(25px) rotateY(-8deg)',
              transformStyle: 'preserve-3d',
              transformOrigin: 'center center',
            }}
          >
            <div
              style={{
                transform: 'translateZ(10px)',
              }}
            >
              <h1 className="hud-title text-2xl font-semibold text-center">R-Hat</h1>
            </div>

            <div
              style={{
                transform: 'translateZ(-5px)',
              }}
              className="absolute inset-0 bg-black/20 rounded-xl blur-sm pointer-events-none"
            />
          </div>

          <div className="flex-1" />
        </header>
      </div>

      {/* Chat Panel - positioned absolutely at the bottom of the screen */}
      <div className="absolute bottom-0 left-0 right-0 flex items-end justify-center px-6 pb-0 z-20">
        <div className="w-full max-w-3xl">
          <div className="h-36 rounded-2xl flex flex-col overflow-hidden">
            <TranscriptionPanel transcriptions={transcriptions} />
          </div>
        </div>
      </div>

      <canvas ref={canvasRef} className="hidden"></canvas>

      {currentVideo && (
        <div className="fixed top-1/2 left-6 -translate-y-1/2 w-[28rem] z-40 pointer-events-auto">
          <YouTubePlayer
            video={currentVideo}
            onClose={handleClearVideo}
            className="max-w-none"
          />
        </div>
      )}
    </div>
  );
}
