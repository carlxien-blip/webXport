import { describe, it, expect } from 'vitest';
import { extractDatesNormalized, detectStaleExport } from '../src/background/api-params';

describe('extractDatesNormalized', () => {
  it('YYYY-MM-DD', () => {
    expect(extractDatesNormalized('582204_商品明细_2026-06-02_2026-06-02_x.xlsx'))
      .toEqual(['2026-06-02', '2026-06-02']);
  });
  it('YYYYMMDD（抖店风格）', () => {
    expect(extractDatesNormalized('全店报表_20260605_abc.xls')).toEqual(['2026-06-05']);
  });
  it('YYYY/MM/DD', () => {
    expect(extractDatesNormalized('begin=2026/06/05')).toEqual(['2026-06-05']);
  });
  it('京东 final URL 里的 taskId(19位) / Expires(10位) 不被误当日期', () => {
    const url = 'https://storage.jd.com/sz-store/jdsz/2444174730864615424/x_2026-06-02_2026-06-02_z.xlsx?Expires=1780529958&Signature=abc';
    expect(extractDatesNormalized(url)).toEqual(['2026-06-02', '2026-06-02']);
  });
  it('非法 8 位数字（月日越界）不当日期', () => {
    expect(extractDatesNormalized('id=20269999')).toEqual([]);
  });
});

describe('detectStaleExport', () => {
  const reqYesterday = { begin_date: '2026-06-05', end_date: '2026-06-05' };
  it('京东抓到旧任务（文件 06-02 ≠ 请求 06-05）→ 判 stale', () => {
    const name = '582204_商品明细_2026-06-02_2026-06-02_x.xlsx';
    const s = detectStaleExport(reqYesterday, name);
    expect(s).not.toBeNull();
    expect(s!.found).toContain('2026-06-02');
    expect(s!.requested).toContain('2026-06-05');
  });
  it('日期对上（06-05）→ 不 stale', () => {
    expect(detectStaleExport(reqYesterday, 'x_2026-06-05_2026-06-05_y.xlsx')).toBeNull();
  });
  it('请求是区间，文件含区间端点 → 不 stale', () => {
    const req = { begin_date: '2026-06-01', end_date: '2026-06-05' };
    expect(detectStaleExport(req, 'x_2026-06-01_2026-06-05_y.xlsx')).toBeNull();
  });
  it('请求无日期参数 → 不判（返回 null）', () => {
    expect(detectStaleExport({}, 'x_2026-06-02_y.xlsx')).toBeNull();
  });
  it('文件名不含日期 → 无法判（返回 null，不误伤）', () => {
    expect(detectStaleExport(reqYesterday, 'report.xlsx')).toBeNull();
  });
  it('天猫 sycm：文件名是今天的生成时间戳（比请求更新，非旧数据）→ 不误杀', () => {
    // 请求 06-04，但 sycm 文件名永远是生成日 20260607，真实数据日期在文件内「统计日期」列。
    // 20260607 比 06-04 新，不是旧数据，不能判 stale。
    const req = { begin_date: '2026-06-04', end_date: '2026-06-04' };
    expect(detectStaleExport(req, '全部数据_20260607_af71448555dc923b46f798f82496c451.xlsx')).toBeNull();
  });
  it('请求今天、却抓到更旧的任务 → 仍判 stale（更旧才拦的边界）', () => {
    const req = { begin_date: '2026-06-07', end_date: '2026-06-07' };
    expect(detectStaleExport(req, 'x_2026-06-05_2026-06-05_y.xlsx')).not.toBeNull();
  });
});

import { isJdDownloadCenterChain } from '../src/background/api-params';

describe('isJdDownloadCenterChain（之前 bug：URL 里 host 前是 / 不是 .，锚点永不匹配）', () => {
  it('真实 jd-spu 链路（submit szgateway + poll getFileLink）→ true', () => {
    expect(isJdDownloadCenterChain({
      submit: { url: 'https://szgateway.jd.com/api/lowcode/download/productDetail/table/offlineProductTable.ajax' },
      polls: [{ url: 'https://szgateway.jd.com/api/common/downloadCenter/getFileLink.ajax?taskId=2444174730864615424' }],
    })).toBe(true);
  });
  it('非京东链路 → false', () => {
    expect(isJdDownloadCenterChain({
      submit: { url: 'https://sycm.taobao.com/x.json' },
      polls: [{ url: 'https://sycm.taobao.com/download.json' }],
    })).toBe(false);
  });
  it('京东但没 getFileLink poll（比如同步导出）→ false（不误伤 jd-shop）', () => {
    expect(isJdDownloadCenterChain({
      submit: { url: 'https://szgateway.jd.com/api/x/directExport.ajax' },
      polls: [],
    })).toBe(false);
  });
  it('submit 不是 URL → false 不崩', () => {
    expect(isJdDownloadCenterChain({ submit: { url: '' }, polls: [] })).toBe(false);
  });
});

import { isSycmFetchDataChain } from '../src/background/api-params';

describe('isSycmFetchDataChain（天猫 sycm 自定义取数，stale 检测必须豁免）', () => {
  it('真实 sycm createReport 链 → true', () => {
    expect(isSycmFetchDataChain({
      submit: { url: 'https://sycm.taobao.com/lyone/fetchData/createReport.json' },
    })).toBe(true);
  });
  it('京东链 → false', () => {
    expect(isSycmFetchDataChain({
      submit: { url: 'https://jzt-api.jd.com/dataCenter/customreport/msa/report/downloadData' },
    })).toBe(false);
  });
  it('submit 不是 URL → false 不崩', () => {
    expect(isSycmFetchDataChain({ submit: { url: '' } })).toBe(false);
  });
  // 真实 bug（0.3.24 用户）：录制冻结的文件名 20260610 比请求 06-11 更旧，
  // 加上新签名 URL 的今天 20260612 → detectStaleExport 误判 stale，把正确导出杀掉。
  // 修复后 runner 对 sycm 链整体跳过 detectStaleExport，这里锁住「不豁免就会误报」的前提。
  it('印证误报前提：sycm 文件名+URL 喂进 detectStaleExport 会被误判 stale（所以必须按链豁免）', () => {
    const req = { begin_date: '2026-06-11', end_date: '2026-06-11' };
    const frozenNameAndFreshUrl = '天猫店铺数据-6月9日_20260610_x.xlsx https://oss/...20260612...xlsx';
    expect(detectStaleExport(req, frozenNameAndFreshUrl)).not.toBeNull();
  });
});

import { isJztReportChain } from '../src/background/api-params';

describe('isJztReportChain（京准通：jzt-api downloadData + reportInfo/list poll）', () => {
  it('真实京准通链 → true', () => {
    expect(isJztReportChain({
      submit: { url: 'https://jzt-api.jd.com/dataCenter/customreport/msa/report/downloadData?requestFrom=0&businessFrom=1' },
      polls: [{ url: 'https://atoms-api.jd.com/api/download/common/asyn/download/reportInfo/list' }],
    })).toBe(true);
  });
  it('京东商智(jdsz)链 → false（不和 jdsz 串台）', () => {
    expect(isJztReportChain({
      submit: { url: 'https://szgateway.jd.com/api/lowcode/download/productDetail/table/offlineProduct' },
      polls: [{ url: 'https://szgateway.jd.com/api/common/downloadCenter/getFileLink.ajax?taskId=1' }],
    })).toBe(false);
  });
  it('jzt 但没 reportInfo/list poll → false', () => {
    expect(isJztReportChain({
      submit: { url: 'https://jzt-api.jd.com/dataCenter/customreport/msa/report/downloadData' },
      polls: [],
    })).toBe(false);
  });
});
