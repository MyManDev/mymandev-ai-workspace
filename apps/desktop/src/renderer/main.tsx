import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const container = document.getElementById("root");
if (container === null) {
  throw new Error("index.html has no element with the id root.");
}

createRoot(container).render(
  <StrictMode>
    <App
      appVersion={import.meta.env.APP_VERSION}
      electronVersion={window.desktop?.electronVersion}
      runtime={window.desktop?.runtime}
      repositories={window.desktop?.repositories}
      projectRepositories={window.desktop?.projectRepositories}
      account={window.desktop?.account}
      connection={window.desktop?.connection}
      workspaces={window.desktop?.workspaces}
      people={window.desktop?.people}
      peopleActions={window.desktop?.peopleActions}
      invitations={window.desktop?.invitations}
      invitationActions={window.desktop?.invitationActions}
      joinRequests={window.desktop?.joinRequests}
      joinRequestActions={window.desktop?.joinRequestActions}
      claims={window.desktop?.claims}
      claimMarks={window.desktop?.claimMarks}
      ownershipNotices={window.desktop?.ownershipNotices}
      newVersion={window.desktop?.newVersion}
      ownJoinRequests={window.desktop?.ownJoinRequests}
      ownJoinRequestActions={window.desktop?.ownJoinRequestActions}
      agents={window.desktop?.agents}
      shell={window.desktop?.shell}
      grants={window.desktop?.grants}
      chat={window.desktop?.chat}
      decisions={window.desktop?.decisions}
      devices={window.desktop?.devices}
      providerConnections={window.desktop?.providerConnections}
    />
  </StrictMode>,
);
