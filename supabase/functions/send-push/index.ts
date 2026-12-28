import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return jsonResponse({ error: "Sign-in is required." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const vapidSubject = Deno.env.get("VAPID_SUBJECT");
  if (!supabaseUrl || !anonKey || !vapidPublicKey || !vapidPrivateKey || !vapidSubject) {
    return jsonResponse({ error: "Push service secrets are not configured." }, 500);
  }
  if (!vapidSubject.startsWith("mailto:") && !vapidSubject.startsWith("https://")) {
    return jsonResponse({ error: "VAPID_SUBJECT must be a mailto or HTTPS contact URL." }, 500);
  }

  let payload: { title?: unknown; body?: unknown; url?: unknown; tag?: unknown };
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }
  if (typeof payload.body !== "string" || payload.body.length < 1 || payload.body.length > 300) {
    return jsonResponse({ error: "Notification body is invalid." }, 400);
  }

  const origin = request.headers.get("Origin");
  let targetUrl: URL;
  try {
    if (!origin || typeof payload.url !== "string") throw new Error("Missing notification origin.");
    targetUrl = new URL(payload.url);
    if (targetUrl.origin !== new URL(origin).origin) throw new Error("Notification URL must match the app origin.");
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : "Notification URL is invalid." }, 400);
  }

  const supabase = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } }
  });
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return jsonResponse({ error: "Supabase session is invalid." }, 401);

  const { data: subscriptions, error: subscriptionsError } = await supabase
    .from("push_subscriptions")
    .select("endpoint, subscription")
    .eq("user_id", user.id);
  if (subscriptionsError) return jsonResponse({ error: subscriptionsError.message }, 500);

  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
  const title = typeof payload.title === "string" && payload.title.length <= 80 ? payload.title : "Trackly";
  const tag = typeof payload.tag === "string" && payload.tag.length <= 100 ? payload.tag : "trackly-alert";
  const notification = JSON.stringify({ title, body: payload.body, url: targetUrl.href, tag });
  let sent = 0;
  let failed = 0;

  await Promise.all((subscriptions || []).map(async item => {
    try {
      await webpush.sendNotification(item.subscription, notification, { TTL: 300 });
      sent += 1;
    } catch (error) {
      const status = typeof error === "object" && error !== null && "statusCode" in error ? Number(error.statusCode) : 0;
      if (status === 404 || status === 410) {
        const { error: deleteError } = await supabase.from("push_subscriptions").delete().eq("endpoint", item.endpoint);
        if (deleteError) {
          console.error("Could not remove expired push subscription.", deleteError.message);
          failed += 1;
        }
        return;
      }
      console.error("Web push delivery failed.", status || "unknown");
      failed += 1;
    }
  }));

  if (failed) return jsonResponse({ sent, failed }, 502);
  return jsonResponse({ sent });
});
