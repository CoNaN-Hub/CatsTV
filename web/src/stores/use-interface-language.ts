import { create } from "zustand";
import { persist } from "zustand/middleware";

export type InterfaceLanguage = "zh-CN" | "en-US";

export const useInterfaceLanguage = create<{
    language: InterfaceLanguage;
    setLanguage: (language: InterfaceLanguage) => void;
}>()(persist(set => ({
    language: "zh-CN",
    setLanguage: language => set({ language }),
}), { name: "beeftv:interface-language" }));
