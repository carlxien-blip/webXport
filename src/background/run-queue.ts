/** 串行运行队列。
 *
 *  背景（2026-08 生产实证）：runner 只有一个全局 `isRunning` 布尔锁，撞上就
 *  `throw '已有任务在运行'`，而 scheduler 的 catch 又把它当普通失败吞掉 ——
 *  chrome.alarms 在 SW 唤醒后会把同刻到期的 alarm 一起放出来，一个用户把 4 个
 *  脚本设在同一分钟，于是每天有 3 个任务**静默消失**、数据缺失还没人知道。
 *  诊断库里 jdsz.jd.com 那一簇 `poll exhausted` / `aborted by user` 就是这么来的。
 *
 *  这里只做一件事：让后到的等前一个跑完，别丢。带两道兜底 ——
 *  ① 队列有上限，卡住时不会无限堆积；② 等待有超时，前一个卡死不会把后面永久堵住。
 *
 *  刻意不依赖 chrome.* —— 单测直接跑这个文件。
 */

/** 最多排多少个（不含正在跑的那个）。定时脚本再多也就几个，超了必是出事了。 */
export const MAX_QUEUED_RUNS = 5;
/** 排队等待上限。超过就放弃这次并让位，绝不无限等。
 *  取值：单次 run 自身超时是 5 分钟量级，20 分钟足够排完一串正常任务。 */
export const QUEUE_WAIT_TIMEOUT_MS = 20 * 60_000;

export class RunQueue {
  /** 队尾。每个排队者挂在前一个后面形成串行链。 */
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;

  constructor(
    private readonly maxQueued: number = MAX_QUEUED_RUNS,
    private readonly waitTimeoutMs: number = QUEUE_WAIT_TIMEOUT_MS,
  ) {}

  /** 还在排队等待的个数（**不含**正在跑的那个）——`queued--` 在轮到自己开跑时就执行了。
   *  popup 的「还有 N 个排队」直接读这个数。 */
  get waiting(): number {
    return this.queued;
  }

  /**
   * 排到自己才 resolve。返回 release()——调用方**必须**在 finally 里调，
   * 否则后面的人永远排不上。
   * 抛错的两种情况（都属于「已经出事了」，要让调用方看见、别再吞）：
   * 队列满 / 等待超时。
   */
  async acquire(): Promise<() => void> {
    if (this.queued >= this.maxQueued) {
      throw new Error(
        `前面已经排了 ${this.queued} 个任务（上限 ${this.maxQueued}），这次先不排——多半是有任务卡住了，去看看运行历史`,
      );
    }
    this.queued++;

    let release!: () => void;
    let released = false;
    const mine = new Promise<void>((r) => { release = r; });
    const done = (): void => {
      if (released) return;
      released = true;
      release();
    };

    const prev = this.tail;
    // 不管前一个是 resolve 还是 reject，链子都要往下走——绝不断链。
    this.tail = prev.then(() => mine, () => mine);

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(
            `排队等待超过 ${Math.round(this.waitTimeoutMs / 60_000)} 分钟，前一个任务疑似卡死——这次跳过`,
          )),
          this.waitTimeoutMs,
        );
        prev.then(resolve, resolve);
      });
    } catch (e) {
      // 等超时也要让位，不然把后面排队的一起堵死。
      done();
      throw e;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.queued--;
    }

    return done;
  }
}
