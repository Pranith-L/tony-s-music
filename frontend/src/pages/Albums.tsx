import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Disc3, Play, ChevronRight, Sparkles } from 'lucide-react';
import { Album } from '../types/index.js';
import { api } from '../services/api.js';
import { AlbumDownloadButton } from '../components/AlbumDownloadButton.js';
import { SEO } from '../components/SEO.js';

export const AlbumsPage: React.FC = () => {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  useEffect(() => {
    async function loadAlbums() {
      try {
        const data = await api.albums.getAll();
        setAlbums(data);
      } catch (err) {
        console.error('Failed to load albums:', err);
      } finally {
        setIsLoading(false);
      }
    }
    loadAlbums();
  }, []);

  return (
    <div className="space-y-8 max-w-[1600px] mx-auto">
      <SEO
        title="Telugu Devotional Albums — Rev. Tony Prakash"
        description="Explore official Telugu Christian devotional albums by Rev. Tony Prakash including Naa Aasha, Nee Sannidhi, and Neetho."
        canonical="https://tony-prakash-music.vercel.app/albums"
      />
      {/* Header */}
      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 text-xs uppercase tracking-widest text-[#D4A017] font-semibold font-mono">
          <Disc3 className="w-4 h-4 text-[#FA243C]" />
          <span>Complete Discography • ఆల్బమ్‌లు</span>
        </div>
        <h1 className="text-3xl sm:text-4xl font-heading font-bold text-[#1D1D1F]">
          Telugu Devotional Albums & Songbooks
        </h1>
        <p className="text-xs sm:text-sm text-[#86868B] max-w-2xl leading-relaxed">
          Explore devotional studio collections released by Rev. Tony Prakash across thirty years of ministry. Click any album to stream, explore tracklists, and view verified lyrics.
        </p>
      </div>

      {isLoading ? (
        <div className="py-24 text-center">
          <div className="w-10 h-10 border-2 border-[#FA243C] border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-xs text-[#86868B]">Loading albums...</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-6">
          {albums.map((album) => (
            <Link
              key={album.id}
              to={`/albums/${album.slug}`}
              className="group min-w-0 p-3 sm:p-4 rounded-2xl bg-[#F5F5F7]/80 hover:bg-[#FEE2E2] border border-[#E5E5EA] hover:border-[#FA243C]/50 transition-all duration-300 shadow-lg space-y-3 flex flex-col justify-between"
            >
              <div>
                <div className="relative aspect-square rounded-xl overflow-hidden bg-[#F2F2F7] mb-3 shadow-md border border-[#E5E5EA]">
                  <img
                    src={album.coverImage}
                    alt={album.titleEnglish}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                  />
                  <div className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-black/80 backdrop-blur-md text-[10px] font-mono text-[#D4A017] border border-[#D4A017]/30">
                    {album.releaseYear}
                  </div>
                  {/* Floating Play Button on Hover */}
                  <div className="absolute bottom-3 right-3 w-10 h-10 rounded-full bg-gradient-to-tr from-[#FC3C44] to-[#FA243C] text-[#FFFFFF] flex items-center justify-center shadow-xl border border-[#D4A017]/40 opacity-0 group-hover:opacity-100 translate-y-2 group-hover:translate-y-0 transition-all duration-300">
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  </div>
                </div>

                <div className="space-y-1">
                  <h2 className="font-telugu text-base sm:text-lg font-bold text-[#1D1D1F] group-hover:text-[#FA243C] transition-colors leading-tight break-words">
                    {album.titleTelugu}
                  </h2>
                  <h3 className="text-xs text-[#86868B] truncate">
                    {album.titleEnglish}
                  </h3>
                  <p className="text-[11px] text-[#86868B]/80 line-clamp-2 mt-2 leading-relaxed">
                    {album.description}
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-[#E5E5EA] flex flex-wrap items-center justify-between text-xs text-[#D4A017] font-semibold gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                  <span>{album._count?.tracks || album.tracks?.length || 10} Songs</span>
                  <AlbumDownloadButton album={album} tracks={album.tracks || []} variant="compact" className="max-w-full text-left" />
                </div>
                <span className="flex items-center gap-1 group-hover:translate-x-1 transition-transform text-[#FA243C]">
                  <span>Listen</span>
                  <ChevronRight className="w-4 h-4" />
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
};
