import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, LoginPage, RequireAuth } from './lib/auth';
import Shell from './pages/Shell';
import Home from './pages/Home';
import ModulePage from './pages/ModulePage';
import Settings from './pages/Settings';
import BooksTab from './pages/settings/BooksTab';
import GeneralTab from './pages/settings/GeneralTab';
import InfrastructureTab from './pages/settings/InfrastructureTab';
import MoviesTab from './pages/settings/MoviesTab';
import MusicTab from './pages/settings/MusicTab';
import TvTab from './pages/settings/TvTab';
import UsersTab from './pages/settings/UsersTab';
import Tv from './pages/Tv';
import TvSeriesDetail from './pages/TvSeriesDetail';
import Movies from './pages/Movies';
import MovieDetail from './pages/MovieDetail';
import Music from './pages/Music';
import ArtistDetail from './pages/ArtistDetail';
import AlbumDetail from './pages/AlbumDetail';
import Books from './pages/Books';
import AuthorDetail from './pages/AuthorDetail';
import BookDetail from './pages/BookDetail';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

// TV (issue #104), Movies (issue #38), Music (issue #42) and Books
// (issue #46) have real pages; the rest stay roadmap stubs until their
// milestones land.
const MODULE_ROUTES = [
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
              <Route path="books" element={<Books />} />
              <Route path="books/authors/:id" element={<AuthorDetail />} />
              <Route path="books/books/:id" element={<BookDetail />} />
              {MODULE_ROUTES.map((mod) => (
                <Route
                  key={mod.path}
                  path={mod.path}
                  element={<ModulePage name={mod.name} milestone={mod.milestone} />}
                />
              ))}
              {/* Tabbed settings area (issue #206, #117 decision): the shell
                  lives in pages/Settings.tsx, the sections under
                  pages/settings/. Module tabs derive from the server module
                  registry, so #166 can hide modules without another
                  restructure. */}
              <Route path="settings" element={<Settings />}>
                <Route index element={<Navigate to="general" replace />} />
                <Route path="general" element={<GeneralTab />} />
                <Route path="infrastructure" element={<InfrastructureTab />} />
                <Route path="users" element={<UsersTab />} />
                <Route path="tv" element={<TvTab />} />
                <Route path="movies" element={<MoviesTab />} />
                <Route path="music" element={<MusicTab />} />
                <Route path="books" element={<BooksTab />} />
                <Route path="*" element={<Navigate to="/settings/general" replace />} />
              </Route>
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}