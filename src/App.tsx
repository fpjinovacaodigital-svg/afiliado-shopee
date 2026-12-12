import { useEffect } from 'react';
import { PAGE_MARKUP } from './pageMarkup';
import { initSiteInteractions } from './initInteractions';

export default function App() {
  useEffect(() => {
    const cleanup = initSiteInteractions();
    return cleanup;
  }, []);

  return <div dangerouslySetInnerHTML={{ __html: PAGE_MARKUP }} />;
}
