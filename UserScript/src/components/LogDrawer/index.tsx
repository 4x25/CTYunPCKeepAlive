import { useMemo, useState } from "react";
import { App, Button, ConfigProvider, Drawer, Empty, Flex, Input, Select, Switch, Tag } from "antd";
import useLog from "../../hooks/useLog";
import { formatLogEntry, formatLogTime, LOG_LIMIT, LOG_SCOPES, type LogLevel, type LogScope } from "../../utils/logger";
import "./index.less";

const colors: Record<LogLevel, string> = { debug: "default", info: "blue", warn: "orange", error: "red" };

export default function LogDrawer({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const logs = useLog((state) => state.logs);
  const debugEnabled = useLog((state) => state.debugEnabled);
  const clear = useLog((state) => state.clear);
  const setDebugEnabled = useLog((state) => state.setDebugEnabled);
  const [level, setLevel] = useState<LogLevel | "normal" | "all">("normal");
  const [scope, setScope] = useState<LogScope | "all">("all");
  const [query, setQuery] = useState("");
  const entries = useMemo(() => logs.map((entry) => ({ entry, text: formatLogEntry(entry) })), [logs]);
  const filteredEntries = useMemo(() => entries.filter(({ entry, text }) =>
    (level === "all" || (level === "normal" ? entry.level !== "debug" : entry.level === level)) &&
    (scope === "all" || entry.scope === scope) &&
    text.toLowerCase().includes(query.trim().toLowerCase()),
  ), [entries, level, scope, query]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(filteredEntries.map(({ text }) => text).join("\n\n"));
      message.success(`已复制 ${filteredEntries.length} 条日志`);
    } catch {
      message.error("复制失败，请展开日志后选中文本复制");
    }
  };

  return (
    <ConfigProvider componentSize="small">
      <Drawer title={`运行日志（最近 ${LOG_LIMIT} 条）`} size="80vh" placement="bottom" open={visible} onClose={onClose}>
        <div className="ctyun-log-viewer">
          <Flex gap={8} wrap align="center" className="log-toolbar">
            <Select
              aria-label="日志级别"
              value={level}
              onChange={setLevel}
              options={[
                { value: "normal", label: "日常日志" },
                { value: "all", label: "全部级别" },
                ...(["info", "warn", "error", "debug"] as const).map((value) => ({ value, label: value.toUpperCase() })),
              ]}
            />
            <Select
              aria-label="日志模块"
              value={scope}
              onChange={setScope}
              options={[
                { value: "all", label: "全部模块" },
                ...Object.entries(LOG_SCOPES).map(([value, label]) => ({ value, label })),
              ]}
            />
            <Input
              aria-label="搜索日志"
              placeholder="搜索桌面、任务或错误"
              allowClear
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Flex gap={6} align="center">
              <Switch
                aria-label="记录调试日志"
                size="small"
                checked={debugEnabled}
                onChange={(enabled) => {
                  setDebugEnabled(enabled);
                  setLevel(enabled ? "all" : "normal");
                }}
              />
              调试日志
            </Flex>
            <Button size="small" disabled={!filteredEntries.length} onClick={copy}>复制筛选结果</Button>
            <Button size="small" disabled={!logs.length} onClick={clear}>清空</Button>
            <span className="log-count">{filteredEntries.length} / {logs.length} 条</span>
          </Flex>
          <div className="log-entries" aria-label="运行日志列表">
            {!filteredEntries.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配日志" />}
            {filteredEntries.map(({ entry }) => (
              <details key={entry.id} className={`log-entry log-${entry.level}`}>
                <summary>
                  <span className="log-heading">
                    <time dateTime={new Date(entry.timestamp).toISOString()}>{formatLogTime(entry.timestamp)}</time>
                    <Tag color={colors[entry.level]}>{entry.level.toUpperCase()}</Tag>
                    <span>{LOG_SCOPES[entry.scope]}</span>
                  </span>
                  <span className="log-message">
                    {entry.context.desktopName ? `【${entry.context.desktopName}】` : ""}
                    {entry.message}
                  </span>
                </summary>
                <code>{entry.event}</code>
                <pre>{JSON.stringify(entry.context, null, 2)}</pre>
              </details>
            ))}
          </div>
        </div>
      </Drawer>
    </ConfigProvider>
  );
}
