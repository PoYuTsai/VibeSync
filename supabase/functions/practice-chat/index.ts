import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { withOperationalErrorMonitoring } from "../_shared/operational_error_monitor.ts";
import { callDeepSeek, callDeepSeekWithUsage } from "./deepseek.ts";
import { callClaude } from "./claude.ts";
import {
  createPracticeChatHandler,
  type PracticeSupabaseClient,
} from "./handler.ts";

export const handleRequest = createPracticeChatHandler({
  createSupabaseClient: () =>
    createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      { auth: { persistSession: false } },
    ) as unknown as PracticeSupabaseClient,
  callDeepSeek,
  callDeepSeekWithUsage,
  callClaude,
  getEnv: (name) => Deno.env.get(name),
});

serve(withOperationalErrorMonitoring("practice-chat", handleRequest));
