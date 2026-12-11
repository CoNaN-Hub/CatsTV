import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { scopedLocalStorage } from "@/lib/user-scope";

type OpenAIBalance = { amount: number; org: string; checkedAt: number };
type ProviderDisplay = {
    dreaminaVisible: boolean;
    openAIVisible: boolean;
    openAIBalance?: OpenAIBalance;
    setDreaminaVisible: (value: boolean) => void;
    setOpenAIVisible: (value: boolean) => void;
    setOpenAIBalance: (amount: number, org: string) => void;
};

export const useCanvasProviderDisplay = create<ProviderDisplay>()(persist(set => ({
    dreaminaVisible: false,
    openAIVisible: false,
    setDreaminaVisible: value => set({ dreaminaVisible: value }),
    setOpenAIVisible: value => set({ openAIVisible: value }),
    setOpenAIBalance: (amount, org) => set({ openAIBalance: { amount, org, checkedAt: Date.now() } }),
}), { name: "beeftv:canvas-provider-display", storage: createJSONStorage(() => scopedLocalStorage) }));

export const usdBalance = new Intl.NumberFormat("zh-CN", {
    style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 2,
});
