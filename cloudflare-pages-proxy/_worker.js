export default {
  async fetch(request, env) {
    if (!env.UPCHARDESK) {
      return new Response("UpcharDesk service binding is not configured.", {
        status: 503,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    return env.UPCHARDESK.fetch(request);
  },
};
