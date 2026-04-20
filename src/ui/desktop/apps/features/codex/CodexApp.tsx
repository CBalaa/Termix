import React from "react";
import { FullScreenAppWrapper } from "@/ui/desktop/apps/FullScreenAppWrapper.tsx";
import { CodexManager } from "@/ui/desktop/apps/features/codex/CodexManager.tsx";

interface CodexAppProps {
  hostId?: string;
}

const CodexApp: React.FC<CodexAppProps> = ({ hostId }) => {
  return (
    <FullScreenAppWrapper hostId={hostId}>
      {(hostConfig, loading) => {
        if (loading) {
          return (
            <div className="flex h-full items-center justify-center">
              <div className="text-center">
                <div className="mx-auto mb-2 h-8 w-8 animate-spin rounded-full border-b-2 border-white" />
                <p className="text-muted-foreground">Loading host...</p>
              </div>
            </div>
          );
        }

        if (!hostConfig) {
          return (
            <div className="flex h-full items-center justify-center">
              <div className="text-center">
                <p className="mb-4 text-red-500">Host not found</p>
              </div>
            </div>
          );
        }

        return (
          <CodexManager
            hostConfig={hostConfig}
            title={hostConfig.name || `${hostConfig.username}@${hostConfig.ip}`}
            isVisible={true}
            embedded={true}
          />
        );
      }}
    </FullScreenAppWrapper>
  );
};

export default CodexApp;
