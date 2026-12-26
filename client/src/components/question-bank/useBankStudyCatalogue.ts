import { useQuery } from "@tanstack/react-query";
import { bankStatus, loadAllBankQuestions } from "./bankApi";

export function useBankStudyCatalogue(enabled: boolean) {
  return useQuery({
    queryKey: ["bank-study-catalogue"],
    enabled,
    queryFn: async () => {
      const status = await bankStatus();
      return {
        installed: status.installed,
        questions: status.installed ? await loadAllBankQuestions() : [],
      };
    },
    staleTime: 0,
  });
}
