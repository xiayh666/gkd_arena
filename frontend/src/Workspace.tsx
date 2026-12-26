import {AuthorizedApplication} from './ui/Application';
import {workspaceLayer} from './application/workspace';
import Workspace from './accounts/Workspace';

export default function AuthorizedWorkspace({index}: {index?: string}) {
  return <AuthorizedApplication layer={workspaceLayer}><Workspace index={index}/></AuthorizedApplication>;
}
