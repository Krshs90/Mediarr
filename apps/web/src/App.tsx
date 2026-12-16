import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, LoginPage, RequireAuth } from './lib/auth';
import Shell from './pages/Shell';
import Home from './pages/Home';
import ModulePage from './pages/ModulePage';
import Settings from './pages/Settings';
import Tv from './pages/Tv';
import TvSeriesDetail from './pages/TvSeriesDetail';
import Movies from './pages/Movies';
import MovieDetail from './pages/MovieDetail';
import Music from './pages/Music';
import ArtistDetail from './pages/ArtistDetail';
import AlbumDetail from './pages/AlbumDetail';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

// TV (issue #104), Movies (issue #38) and Music (issue #42) have real
// pages; the rest stay roadmap stubs until their milestones land.
const MODULE_ROUTES = [
  { path: 'books', name: 'Books', milestone: 'M7' },
  { path: 'games', name: 'Games', milestone: 'M8' },
];

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              element={
                <RequireAuth>
                  <Shell />
                </RequireAuth>
              }
            >
              <Route index element={<Home />} />
              <Route path="tv" element={<Tv />} />
              <Route path="tv/series/:id" element={<TvSeriesDetail />} />
              <Route path="movies" element={<Movies />} />
              <Route path="movies/:id" element={<MovieDetail />} />
              <Route path="music" element={<Music />} />
              <Route path="music/artists/:id" element={<ArtistDetail />} />
              <Route path="music/albums/:id" element={<AlbumDetail />} />
              {MODULE_ROUTES.map((mod) => (
                <Route
                  key={mod.path}
                  path={mod.path}
                  element={<ModulePage name={mod.name} milestone={mod.milestone} />}
                />
              ))}
              <Route path="settings" element={<Settings />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}