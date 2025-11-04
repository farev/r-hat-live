import React from 'react';
import { cn } from '@/lib/utils';
import { TrackedObject } from '../types';

interface BoundingBoxOverlayProps {
  trackedObjects?: TrackedObject[];
}

/**
 * Renders tracked bounding boxes across the entire viewport so the AR HUD can mirror
 * the camera feed positions.
 */
export const BoundingBoxOverlay: React.FC<BoundingBoxOverlayProps> = ({ trackedObjects = [] }) => {
  if (!trackedObjects.length) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-50">
      {trackedObjects.map((obj) => (
        <div
          key={obj.tracker_id}
          className={cn(
            'absolute border-4 box-border rounded-lg shadow-[0_0_12px_rgba(34,197,94,0.4)]',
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
          <span
            className={cn(
              'absolute -top-8 left-0 px-3 py-1 text-sm font-semibold tracking-wide uppercase',
              'bg-black text-green-300 rounded-md shadow-[0_4px_12px_rgba(0,0,0,0.4)]',
              obj.status === 'tracking' ? 'text-green-300' : 'text-red-300'
            )}
          >
            {obj.label} ({Math.round(obj.confidence * 100)}%)
          </span>
        </div>
      ))}
    </div>
  );
};
