import {useLayoutEffect} from 'react';
import {DownloadService, type DownloadPort} from '@/downloads/library';
import {useServices} from '@/ui/Application';
import {render} from './render';

// Mount the target in this same application after seeding its local library.
// Unmounting a view keeps the workspace alive until the test cleans up.
export function renderLibrary() {
  let library!: DownloadPort;
  function Bind() {
    const app = useServices();
    useLayoutEffect(() => { library = app.read(DownloadService); }, [app]);
    return null;
  }
  const {rerender} = render(<Bind/>);
  return {library, mount:rerender};
}
