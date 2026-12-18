import { useEffect, useState } from 'react';
import Dashboard from './Dashboard.jsx';
import VerifyPage, { VerifySuccess } from './VerifyPage.jsx';

function parseRoute(pathname) {
  const success = pathname.match(/^\/verify\/([^/]+)\/success\/?$/);
  if (success) return { name: 'success', token: success[1] };
  const verify = pathname.match(/^\/verify\/([^/]+)\/?$/);
  if (verify) return { name: 'verify', token: verify[1] };
  return { name: 'home' };
}

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  if (route.name === 'verify') return <VerifyPage token={route.token} />;
  if (route.name === 'success') return <VerifySuccess token={route.token} />;
  return <Dashboard />;
}
