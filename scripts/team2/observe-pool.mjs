// Lab-only Node preload for scripts/perf/synthetic-mixed-workload.ts.
// Enable driver statistics without changing the queue, transaction or pool limits.
import { setInterval, clearInterval } from "node:timers";
import driver from "oracledb";
if (process.env.STAYLINK_PERF !== "true")
  throw Error("Synthetic benchmark only");
const create = driver.createPool.bind(driver);
driver.createPool = async (options) => {
  if (
    !/^127\.0\.0\.1:\d+\/FREEPDB1$/.test(options.connectString) ||
    !options.user.startsWith("STL_LAB_")
  )
    throw Error("Local lab required");
  const pool = await create({ ...options, enableStatistics: true });
  const close = pool.close.bind(pool);
  let peak = 0;
  const sample = setInterval(() => {
    peak = Math.max(peak, pool.connectionsInUse);
  }, 5);
  sample.unref();
  pool.close = async (...args) => {
    clearInterval(sample);
    const stats = pool.getStatistics();
    const {
      poolMax,
      queueMax,
      connectionRequests,
      rejectedRequests,
      requestTimeouts,
      maximumQueueLength,
      averageTimeInQueue,
      maximumTimeInQueue,
      requestsEnqueued,
      timeInQueue,
      connectionsOpen,
    } = stats;
    const { maxRSS, userCPUTime, systemCPUTime } = process.resourceUsage();
    console.error(
      JSON.stringify({
        poolMax,
        queueMax,
        peak,
        connectionRequests,
        rejectedRequests,
        requestTimeouts,
        maximumQueueLength,
        averageTimeInQueue,
        maximumTimeInQueue,
        requestsEnqueued,
        timeInQueue,
        connectionsOpen,
        maxRSS,
        userCPUTime,
        systemCPUTime,
      }),
    );
    return close(...args);
  };
  return pool;
};
