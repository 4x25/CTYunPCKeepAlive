import { FC } from "react";
import { useEventListener, useUpdate } from "ahooks";
import AntLayout from "./layouts/AntLayout";
import AppLayout from "./layouts/AppLayout";
import ExternalLayout from "./layouts/ExternalLayout";
import Login from "./pages/Login";
import DesktopList from "./pages/DesktopList";
import LoginDrawer from "./components/LoginDrawer";
import { handleCredentialFailure, invalidateAssistantAccount } from "./utils/assistant";

const App: FC<{}> = () => {
  const update = useUpdate();
  useEventListener("pushstate", () => update());
  useEventListener("replacestate", () => update());
  useEventListener("hashchange", () => update());
  useEventListener("CTYunPCKeepAlive:credentials-saved", invalidateAssistantAccount);
  useEventListener("CTYunPCKeepAlive:credentials-unavailable", handleCredentialFailure);

  return (
    <AntLayout>
      <AppLayout>
        {location.hash.startsWith("#/login") ? (
          <Login />
        ) : location.hash.startsWith("#/desktop-list") ? (
          <ExternalLayout>
            <DesktopList />
          </ExternalLayout>
        ) : null}
      </AppLayout>
      <LoginDrawer />
    </AntLayout>
  );
};

export default App;
