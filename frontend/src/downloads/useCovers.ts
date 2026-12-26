import {useServices} from '../ui/Application';
import {useSnapshot} from '../ui/useService';
import {PosterService} from './covers';

export function useCovers() {
  const app = useServices();
  const posters = app.read(PosterService);
  return useSnapshot(app, posters.changes, posters.snapshot());
}
