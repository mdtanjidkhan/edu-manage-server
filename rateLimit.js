const { Ratelimit } = require("@upstash/ratelimit");
const { Redis } = require("@upstash/redis");

// Upstash-এর env থাকলে Redis ব্যবহার হবে (Vercel-এর জন্য ঠিক)।
// না থাকলে মেমরিতে গণনা হবে (শুধু লোকাল টেস্টের জন্য)।
const hasUpstash = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
);
const redis = hasUpstash ? Redis.fromEnv() : null;
const memoryStore = new Map();


const getClientIp = (req) => {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded) return forwarded.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
};

// ফলাফল: { success: true/false, retryAfter: সেকেন্ড }
const createLimiter = ({ name, limit, windowSeconds }) => {
  if (hasUpstash) {
    const limiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(limit, `${windowSeconds} s`),
      prefix: `ratelimit:${name}`,
    });

    return async (key) => {
      try {
        const result = await limiter.limit(key);
        return {
          success: result.success,
          retryAfter: Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)),
        };
      } catch (error) {
        // Upstash-এ সমস্যা হলে সাইট বন্ধ না করে অনুমতি দেওয়া হচ্ছে
        console.error("Rate limit error:", error.message);
        return { success: true, retryAfter: 0 };
      }
    };
  }

  return async (key) => {
    const now = Date.now();
    const storeKey = `${name}:${key}`;

    if (memoryStore.size > 5000) {
      for (const [k, v] of memoryStore) {
        if (v.resetAt <= now) memoryStore.delete(k);
      }
    }

    const entry = memoryStore.get(storeKey);
    if (!entry || entry.resetAt <= now) {
      memoryStore.set(storeKey, { count: 1, resetAt: now + windowSeconds * 1000 });
      return { success: true, retryAfter: 0 };
    }

    entry.count += 1;
    if (entry.count > limit) {
      return { success: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { success: true, retryAfter: 0 };
  };
};

// Express middleware
const rateLimitMiddleware = ({ name, limit, windowSeconds, message }) => {
  const check = createLimiter({ name, limit, windowSeconds });

  return async (req, res, next) => { 
    const { success, retryAfter } = await check(getClientIp(req));
   
    if (!success) {
      res.set("Retry-After", String(retryAfter));
      return res.status(429).send({
        success: false,
        message: message || "Too many requests. Please try again later.",
      });
    }
    next();
  };
};

module.exports = { rateLimitMiddleware, createLimiter, getClientIp };