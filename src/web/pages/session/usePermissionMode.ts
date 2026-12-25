import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, postJson } from "../../app/api";
import { permissionModeMeta, type PermissionMode } from "../../app/permission-modes";

type SettingsSnapshot = {
  permissionMode?: string;
  autoPermissionModel?: string;
};

/**
 * Reads and updates the account's permission mode from inside a chat session.
 * `auto` reacts immediately via AutoPermissionGate; OpenCode rule modes apply on new/resumed sessions.
 */
export function usePermissionMode(enabled: boolean, onError: (message: string) => void) {
  const [mode, setMode] = useState<PermissionMode>("default");
  const [autoModel, setAutoModel] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api<SettingsSnapshot>("/api/settings/providers")
      .then(result => {
        if (!active) return;
        setMode(permissionModeMeta(result.permissionMode).value);
        setAutoModel(typeof result.autoPermissionModel === "string" ? result.autoPermissionModel : "");
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => { active = false; };
  }, [enabled]);

  const choose = useCallback(async (next: PermissionMode) => {
    if (next === mode || saving) return;
    const previous = mode;
    setMode(next);
    setSaving(true);
    try {
      const updated = await postJson<SettingsSnapshot>("/api/settings/providers", { permissionMode: next });
      setMode(permissionModeMeta(updated.permissionMode ?? next).value);
      setAutoModel(typeof updated.autoPermissionModel === "string" ? updated.autoPermissionModel : autoModel);
      onError("");
    } catch (failure) {
      setMode(previous);
      onError(errorMessage(failure, "Não foi possível alterar o modo de permissão."));
    } finally {
      setSaving(false);
    }
  }, [mode, saving, autoModel, onError]);

  return { mode, autoModel, loaded, saving, choose };
}
