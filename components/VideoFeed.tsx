
import React, { useEffect } from 'react';
import { cn } from "@/lib/utils";
import { TrackedObject } from '../types';

interface VideoFeedProps {
  mediaStream: MediaStream | null;
  videoRef: React.RefObject<HTMLVideoElement>;
  trackedObjects?: TrackedObject[];
  className?: string;
  variant?: 'panel' | 'background';
}

export const VideoFeed: React.FC<VideoFeedProps> = ({
  mediaStream,
  videoRef,
  trackedObjects = [],
  className,
  variant = 'panel',
}) => {
  useEffect(() => {
    if (videoRef.current && mediaStream) {
      videoRef.current.srcObject = mediaStream;
    }
  }, [mediaStream, videoRef]);

  const isBackground = variant === 'background';

  return (
    <div
      className={cn(
        isBackground ? 'absolute inset-0 z-0' : 'relative w-full h-full',
        className
      )}
    >
      <div
        className={cn(
          'relative w-full h-full overflow-hidden',
          isBackground
            ? 'bg-black'
            : 'bg-[rgba(10,12,14,0.72)] rounded-xl shadow-2xl hud-transition border border-white/10'
        )}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={cn(
            'w-full h-full object-cover transform scaleX-[-1]',
            isBackground ? 'brightness-100' : undefined
          )}
        />

        {!mediaStream && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6">
            <div className={cn(
              'hud-glass rounded-xl p-6 max-w-sm w-full border border-white/10 bg-black/70 backdrop-blur-md',
              isBackground ? 'shadow-2xl' : undefined
            )}>
              <svg className="w-12 h-12 text-gray-300 mb-3 mx-auto" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M21.531 6.531a.5.5 0 0 0-.812-.39l-1.637.91a13.91 13.91 0 0 0-3.328-2.121.5.5 0 0 0-.495.882 12.91 12.91 0 0 1 2.978 1.954l-1.637.91a.5.5 0 0 0 .27.925l3.5-1a.5.5 0 0 0 .16-.959Zm-10.463 1.05a.5.5 0 0 0 .5-.5V3a.5.5 0 0 0-1 0v4.081a.5.5 0 0 0 .5.5Zm-8.25-3.05a.5.5 0 0 0 .16.96l3.5 1a.5.5 0 0 0 .27-.926l-1.637-.91a12.912 12.912 0 0 1 2.978-1.954.5.5 0 1 0-.495-.882A13.91 13.91 0 0 0 4.253 5.23l-1.637-.91a.5.5 0 0 0-.812.39Zm-.813 9.423a.5.5 0 0 0 .812.39l1.637-.91a13.91 13.91 0 0 0 3.328 2.121.5.5 0 0 0 .495-.882 12.91 12.91 0 0 1-2.978-1.954l1.637-.91a.5.5 0 0 0-.27-.925l-3.5 1a.5.5 0 0 0-.16.959Zm18.995 0a.5.5 0 0 0-.16.96l-3.5 1a.5.5 0 0 0-.27-.926l1.637-.91a12.912 12.912 0 0 1-2.978-1.954.5.5 0 1 0 .495-.882 13.91 13.91 0 0 0 3.328 2.121l1.637.91a.5.5 0 0 0 .812-.39ZM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-7 4.5a.5.5 0 0 0 .5.5H11v4.5a.5.5 0 0 0 1 0V17.5h5.5a.5.5 0 0 0 .5-.5V14H5v3.5Z"></path></svg>
              <h2 className="text-lg font-medium text-white">Camera is off</h2>
              <p className="text-sm text-white/70 mt-2">Press the mic button to start the session and bring the feed into the background.</p>
            </div>
          </div>
        )}

        {/* Tracked objects overlay */}
        {trackedObjects.map((obj) => (
          <div
            key={obj.tracker_id}
            className={cn(
              "absolute border-2 z-20 flex justify-center items-center box-border pointer-events-none",
              obj.status === 'tracking' ? 'border-green-400' : 'border-red-400'
            )}
            style={{
              left: `${obj.bbox.x * 100}%`,
              top: `${obj.bbox.y * 100}%`,
              width: `${obj.bbox.width * 100}%`,
              height: `${obj.bbox.height * 100}%`,
              transition: 'left 0.05s ease-out, top 0.05s ease-out, width 0.05s ease-out, height 0.05s ease-out',
            }}
          >
            <span className={cn(
              "absolute -top-6 left-0 text-black text-xs font-bold px-2 py-1 rounded shadow-md transition-colors duration-200",
              obj.status === 'tracking' ? 'bg-green-400' : 'bg-red-400'
            )}>
              {obj.label} ({Math.round(obj.confidence * 100)}%)
            </span>
          </div>
        ))}

        {!isBackground && (
          <div className="pointer-events-none absolute inset-0 ring-2 ring-[rgba(255,255,255,0.12)] rounded-xl"></div>
        )}
      </div>
    </div>
  );
};
