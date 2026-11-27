import { create } from "zustand";

export type AssistantStatus = "idle" | "checking" | "logging-in" | "manual" | "ready" | "error";

const useAssistant = create<{
  active: boolean;
  open: boolean;
  status: AssistantStatus;
  message: string;
  busy: boolean;
}>(() => ({
  active: false,
  open: false,
  status: "idle",
  message: "",
  busy: false,
}));

export default useAssistant;
