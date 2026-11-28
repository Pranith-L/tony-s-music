import React, { useState, useRef } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Volume2,
  Volume1,
  VolumeX,
  Heart,
  FileText,
  ListMusic,
  Maximize2,
  Minimize2,
  SidebarClose,
  SidebarOpen,
} from 'lucide-react';
import { usePlayer } from '../../context/PlayerContext.js';
import { useAuth } from '../../context/AuthContext.js';

function formatSeconds(secs: number): string {
  if (isNaN(secs) || secs < 0) return '0:00';
  const minutes = Math.floor(secs / 60);
  const remaining = Math.floor(secs % 60);
  return `${minutes}:${remaining < 10 ? '0' : ''}${remaining}`;
}

export const BottomPlayer: React.FC = () => {
  const {
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    volume,
    queue,
    isMuted,
    shuffle,
    repeatMode,
    songTheme,
    isRightSidebarOpen,
    rightSidebarTab,
    isFullscreenPlayer,
    togglePlay,
    seek,
    setVolumeLevel,
    toggleMute,
    playNext,
    playPrev,
    toggleShuffle,
    toggleRepeat,
    toggleLikeTrack,
    isLiked,
    toggleRightSidebar,
    setRightSidebarTab,
    toggleFullscreenPlayer,
    setFullscreenPlayer,
    setFullscreenView,
    remainingSkips,
    isBackingTrack,
    hasTrackAccess,
    setShowPreviewLimitModal,
  } = usePlayer();

  const { isSubscriber } = useAuth();
  const [hoverSeekTime, setHoverSeekTime] = useState<number | null>(null);
  const [hoverSeekPos, setHoverSeekPos] = useState<number>(0);
  const progressBarRef = useRef<HTMLDivElement>(null);

  if (!currentTrack) return null;

  const progressPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const liked = isLiked(currentTrack.id);

  const handleProgressBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!progressBarRef.current || duration <= 0) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, clickX / rect.width));
    seek(ratio * duration);
  };

  const handleProgressBarMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!progressBarRef.current || duration <= 0) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    const hoverX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, hoverX / rect.width));
    setHoverSeekTime(ratio * duration);
    setHoverSeekPos(hoverX);
  };

  const currentIndex = currentTrack ? queue.findIndex((t) => t.id === currentTrack.id) : -1;
  const upNextCount = currentIndex >= 0 ? Math.max(0, queue.length - 1 - currentIndex) : queue.length;

  const handleLyricsToggle = () => {
    if (window.innerWidth < 1024) {
      setFullscreenView('player');
      setFullscreenPlayer(true);
      setTimeout(() => {
        const el = document.getElementById('spotify-mobile-lyrics-card');
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 100);
      return;
    }
    if (isRightSidebarOpen && rightSidebarTab === 'lyrics') {
      toggleRightSidebar();
    } else {
      setRightSidebarTab('lyrics');
      if (!isRightSidebarOpen) toggleRightSidebar();
    }
  };

  const handleQueueToggle = () => {
    if (window.innerWidth < 1024) {
      setFullscreenView('queue');
      setFullscreenPlayer(true);
      return;
    }
    if (isRightSidebarOpen && rightSidebarTab === 'queue') {
      toggleRightSidebar();
    } else {
      setRightSidebarTab('queue');
      if (!isRightSidebarOpen) toggleRightSidebar();
    }
  };

  const handleNowPlayingToggle = () => {
    if (isRightSidebarOpen && rightSidebarTab === 'now-playing') {
      toggleRightSidebar();
    } else {
      setRightSidebarTab('now-playing');
      if (!isRightSidebarOpen) toggleRightSidebar();
    }
  };

  return (
    <footer
      aria-label="Audio playback controls"
      className="fixed bottom-0 left-0 right-0 z-40 bg-white/92 backdrop-blur-2xl border-t border-[#E5E5EA] shadow-[0_-4px_20px_rgba(0,0,0,0.04)] px-3 sm:px-6 py-2.5 sm:py-3 transition-all"
    >
      <div className="max-w-[1600px] mx-auto flex items-center justify-between gap-3 sm:gap-6">
        {/* ================= LEFT SECTION: Track Info ================= */}
        <div className="flex items-center gap-3 sm:gap-3.5 min-w-0 w-[30%] sm:w-[28%] lg:w-[24%]">
          {/* Track Cover Thumbnail */}
          <div
            onClick={toggleFullscreenPlayer}
            className="relative w-12 h-12 sm:w-14 sm:h-14 rounded-xl overflow-hidden bg-gray-100 border border-[#E5E5EA] shrink-0 shadow-md group cursor-pointer"
            title="Open Fullscreen Player with Live Lyrics & Dynamic Colors"
          >
            <img
              src={currentTrack.coverImage || '/covers/001_prayermp3.jpg'}
              alt={currentTrack.titleEnglish}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
            />
            {isPlaying && (
              <div className="absolute inset-0 bg-black/45 backdrop-blur-[1px] flex items-center justify-center gap-0.5 pointer-events-none">
                <div className="w-1 rounded-full wave-bar-1" style={{ backgroundColor: songTheme.primary }} />
                <div className="w-1 rounded-full wave-bar-2" style={{ backgroundColor: songTheme.secondary }} />
                <div className="w-1 rounded-full wave-bar-3" style={{ backgroundColor: songTheme.primary }} />
                <div className="w-1 rounded-full wave-bar-4" style={{ backgroundColor: songTheme.secondary }} />
              </div>
            )}
          </div>

          {/* Title & Artist with Telugu Script */}
          <div className="min-w-0 overflow-hidden space-y-0.5">
            <div className="flex items-center gap-2">
              <span
                className="text-xs sm:text-sm font-semibold text-[#1D1D1F] truncate leading-tight hover:underline cursor-pointer"
                onClick={toggleFullscreenPlayer}
                title="Open Fullscreen Player"
              >
                {currentTrack.titleEnglish}
              </span>
              {isBackingTrack(currentTrack) && !hasTrackAccess(currentTrack) && (
                <button
                  onClick={() => setShowPreviewLimitModal(true)}
                  className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-[#D4A017]/20 text-[#D4A017] border border-[#D4A017]/40 hover:bg-[#D4A017] hover:text-[#0E0305] transition-colors shrink-0"
                  title="30s Studio Preview • Click to Unlock"
                >
                  30s Preview • ₹99
                </button>
              )}
            </div>
            <div className="text-[11px] font-telugu text-[#D4A017] truncate flex items-center gap-1.5">
              <span className="truncate">{currentTrack.titleTelugu}</span>
              <span className="text-[#86868B]">•</span>
              <span className="text-[#86868B] text-[10px] font-sans truncate">
                {currentTrack.singer || 'Rev. Tony Prakash'}
              </span>
            </div>
          </div>

          {/* Like / Heart Action */}
          <button
            onClick={() => toggleLikeTrack(currentTrack.id)}
            className="p-1.5 rounded-full transition-transform hover:scale-110 shrink-0"
            style={{ color: liked ? songTheme.primary : '#86868B' }}
            title={liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
          >
            <Heart className={`w-4 h-4 sm:w-5 sm:h-5 ${liked ? 'fill-current' : ''}`} />
          </button>
        </div>

        {/* ================= CENTER SECTION: Controls & Scrub Bar ================= */}
        <div className="flex flex-col items-center gap-1.5 w-[45%] sm:w-[44%] lg:w-[48%] max-w-2xl">
          {/* Top Control Buttons */}
          <div className="flex items-center gap-2 sm:gap-5">
            {/* Shuffle */}
            <button
              onClick={toggleShuffle}
              className={`p-1.5 rounded-full transition-colors relative ${
                shuffle ? 'text-[#FA243C]' : 'text-[#86868B] hover:text-[#1D1D1F]'
              }`}
              title={shuffle ? 'Shuffle enabled' : 'Shuffle disabled'}
            >
              <Shuffle className="w-4 h-4" />
              {shuffle && (
                <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-1 h-1 bg-[#FA243C] rounded-full" />
              )}
            </button>

            {/* Previous */}
            <button
              onClick={playPrev}
              className="p-1.5 text-[#86868B] hover:text-[#1D1D1F] transition-colors hover:scale-105"
              title="Previous song"
            >
              <SkipBack className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
            </button>

            {/* Play / Pause Center Button */}
            <button
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-9 h-9 sm:w-11 sm:h-11 rounded-full text-white flex items-center justify-center border border-white/20 hover:scale-105 active:scale-95 transition-all"
              style={{
                background: `linear-gradient(135deg, ${songTheme.primary}, ${songTheme.secondary})`,
                boxShadow: `0 4px 18px rgba(${songTheme.primaryRgb}, 0.35)`,
              }}
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
              ) : (
                <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current ml-0.5" />
              )}
            </button>

            {/* Next */}
            <div className="relative group/skip">
              <button
                onClick={playNext}
                className="p-1.5 text-[#86868B] hover:text-[#1D1D1F] transition-colors hover:scale-105"
                title={
                  isSubscriber
                    ? 'Next song (Unlimited VIP skips)'
                    : `Next song (${remainingSkips}/6 skips left today)`
                }
              >
                <SkipForward className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
              </button>
              {!isSubscriber && (
                <span
                  className="hidden sm:inline-block absolute -top-1 -right-1 text-[8px] font-mono px-1 rounded-full bg-[#FA243C]/40 text-[#FA243C] border border-[#FA243C]/60 pointer-events-none"
                  title={`${remainingSkips} free skips left`}
                >
                  {remainingSkips}
                </span>
              )}
            </div>

            {/* Repeat */}
            <button
              onClick={toggleRepeat}
              className={`p-1.5 rounded-full transition-colors relative ${
                repeatMode !== 'off' ? 'text-[#FA243C]' : 'text-[#86868B] hover:text-[#1D1D1F]'
              }`}
              title={`Repeat: ${repeatMode}`}
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="w-4 h-4" />
              ) : (
                <Repeat className="w-4 h-4" />
              )}
              {repeatMode !== 'off' && (
                <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-1 h-1 bg-[#FA243C] rounded-full" />
              )}
            </button>
          </div>

          {/* Bottom Scrub Bar */}
          <div className="w-full flex items-center gap-2 sm:gap-3 text-[10px] sm:text-xs font-mono text-[#86868B]">
            <span className="w-8 text-right select-none">{formatSeconds(currentTime)}</span>

            {/* Interactive Progress Bar */}
            <div
              ref={progressBarRef}
              onClick={handleProgressBarClick}
              onMouseMove={handleProgressBarMouseMove}
              onMouseLeave={() => setHoverSeekTime(null)}
              className="relative flex-1 h-1.5 bg-gray-100 rounded-full cursor-pointer group py-1 -my-1"
            >
              <div className="absolute inset-0 bg-gray-100 rounded-full overflow-hidden border border-[#E5E5EA]">
                <div
                  className="h-full rounded-full transition-all group-hover:brightness-110"
                  style={{
                    width: `${progressPercent}%`,
                    background: `linear-gradient(90deg, ${songTheme.primary}, ${songTheme.secondary})`,
                  }}
                />
              </div>

              <div
                className="absolute top-1/2 -translate-y-1/2 w-3 h-3 bg-[#FFFFFF] rounded-full shadow-md opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none -translate-x-1/2"
                style={{
                  left: `${progressPercent}%`,
                  borderColor: songTheme.primary,
                  borderWidth: '2px',
                }}
              />

              {hoverSeekTime !== null && (
                <div
                  className="absolute -top-7 -translate-x-1/2 bg-gray-100 border border-[#E5E5EA] text-[#1D1D1F] text-[10px] font-mono px-1.5 py-0.5 rounded shadow pointer-events-none"
                  style={{ left: `${hoverSeekPos}px` }}
                >
                  {formatSeconds(hoverSeekTime)}
                </div>
              )}
            </div>

            <span className="w-8 select-none">{formatSeconds(duration)}</span>
          </div>
        </div>

        {/* ================= RIGHT SECTION: Volume & Extras ================= */}
        <div className="flex items-center justify-end gap-1.5 sm:gap-3 w-[25%] sm:w-[28%] lg:w-[24%]">
          {/* Lyrics Button */}
          <button
            onClick={handleLyricsToggle}
            className={`p-1.5 rounded-lg transition-colors hidden sm:flex ${
              isRightSidebarOpen && rightSidebarTab === 'lyrics'
                ? 'text-[#D4A017] bg-[#F2F2F7]'
                : 'text-[#86868B] hover:text-[#1D1D1F]'
            }`}
            title="Lyrics (సాహిత్యం)"
          >
            <FileText className="w-4 h-4" />
          </button>

          {/* Queue Button - Accessible on both mobile and desktop */}
          <button
            onClick={handleQueueToggle}
            className={`p-1.5 rounded-lg transition-colors flex items-center justify-center relative ${
              isRightSidebarOpen && rightSidebarTab === 'queue'
                ? 'text-[#FA243C] bg-[#F2F2F7]'
                : 'text-[#86868B] hover:text-[#1D1D1F]'
            }`}
            title="Queue (రాబోయే గీతాలు)"
          >
            <ListMusic className="w-4 h-4" />
            {upNextCount > 0 && (
              <span className="absolute -top-1 -right-1 px-1 min-w-[14px] h-[14px] rounded-full bg-[#FA243C] text-[9px] font-bold text-white flex items-center justify-center leading-none">
                {upNextCount}
              </span>
            )}
          </button>

          {/* Now Playing Panel Toggle */}
          <button
            onClick={handleNowPlayingToggle}
            className={`p-1.5 rounded-lg transition-colors hidden md:flex ${
              isRightSidebarOpen && rightSidebarTab === 'now-playing'
                ? 'text-[#FA243C] bg-[#F2F2F7]'
                : 'text-[#86868B] hover:text-[#1D1D1F]'
            }`}
            title="Now Playing View"
          >
            {isRightSidebarOpen ? (
              <SidebarClose className="w-4 h-4" />
            ) : (
              <SidebarOpen className="w-4 h-4" />
            )}
          </button>

          {/* Volume Control */}
          <div className="hidden lg:flex items-center gap-1.5 w-24 xl:w-28">
            <button
              onClick={toggleMute}
              className="p-1 text-[#86868B] hover:text-[#1D1D1F] transition-colors"
              title={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="w-4 h-4 text-red-400" />
              ) : volume < 0.5 ? (
                <Volume1 className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              aria-label="Playback volume"
              min="0"
              max="1"
              step="0.01"
              value={isMuted ? 0 : volume}
              onChange={(e) => setVolumeLevel(parseFloat(e.target.value))}
              className="w-full h-1 bg-gray-100 rounded-full cursor-pointer"
              style={{ accentColor: songTheme.primary }}
            />
          </div>

          {/* Fullscreen Player Toggle */}
          <button
            onClick={toggleFullscreenPlayer}
            className={`p-1.5 rounded-lg transition-colors ${
              isFullscreenPlayer
                ? 'text-[#FA243C] bg-[#F2F2F7]'
                : 'text-[#86868B] hover:text-[#1D1D1F]'
            }`}
            title={isFullscreenPlayer ? 'Exit Full Screen' : 'Full Screen Player'}
          >
            {isFullscreenPlayer ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>
    </footer>
  );
};
export default BottomPlayer;
