import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  Alert,
  Switch,
} from "react-native";
import { Eye, EyeOff } from "lucide-react-native";
import { ActionButton } from "@/components/ActionButton";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { useWebdavStore } from "@/stores/webdavStore";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { radius, spacing, touch, typography } from "@/theme/tokens";
import { CloudSyncRefusalError, CloudUploadConflictError } from "@lx/core";
import { PlaybackHandoffControls } from '@/components/PlaybackHandoffControls';

/**
 * WebDAV 同步设置页面。
 *
 * 提供 WebDAV 服务配置（地址 / 用户名 / 密码）、连接测试，以及歌单与
 * 自定义音源的上传 / 下载操作。配置与同步状态通过 webdavStore 管理，
 * 颜色取自 themeStore，与桌面端同步格式兼容。
 */
export function WebDavSyncScreen() {
  const themeMode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(themeMode, systemTheme), accentColor);

  const webdavUrl = useWebdavStore((state) => state.url);
  const webdavUsername = useWebdavStore((state) => state.username);
  const webdavPassword = useWebdavStore((state) => state.password);
  const webdavLoaded = useWebdavStore((state) => state.loaded);
  const autoSyncPlaylists = useWebdavStore((state) => state.autoSyncPlaylists);
  const webdavSyncing = useWebdavStore((state) => state.syncing);
  const webdavMessage = useWebdavStore((state) => state.message);
  const webdavMessageKind = useWebdavStore((state) => state.messageKind);
  const webdavLoadConfig = useWebdavStore((state) => state.loadConfig);
  const webdavSetConfig = useWebdavStore((state) => state.setConfig);
  const setAutoSyncPlaylists = useWebdavStore((state) => state.setAutoSyncPlaylists);
  const webdavTestSync = useWebdavStore((state) => state.testSync);
  const webdavUploadPlaylists = useWebdavStore((state) => state.uploadPlaylists);
  const webdavDownloadPlaylists = useWebdavStore(
    (state) => state.downloadPlaylists,
  );
  const webdavUploadSources = useWebdavStore((state) => state.uploadSources);
  const webdavDownloadSources = useWebdavStore(
    (state) => state.downloadSources,
  );

  const [formUrl, setFormUrl] = useState("");
  const [formUsername, setFormUsername] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [activeAction, setActiveAction] = useState<
    "save" | "test" | "uploadPlaylists" | "downloadPlaylists" | "uploadSources" | "downloadSources" | null
  >(null);
  const usernameInputRef = useRef<TextInput>(null);
  const passwordInputRef = useRef<TextInput>(null);
  const actionInProgress = savingConfig || webdavSyncing || activeAction !== null;
  // 配置未加载完成时禁用所有会写回凭据的按钮/开关，避免用空表单覆盖已存配置
  const actionsDisabled = actionInProgress || !webdavLoaded;

  // 首次进入加载已保存的配置
  useEffect(() => {
    webdavLoadConfig();
  }, [webdavLoadConfig]);

  // 配置加载完成后同步到表单输入
  useEffect(() => {
    if (webdavLoaded) {
      setFormUrl(webdavUrl);
      setFormUsername(webdavUsername);
      setFormPassword(webdavPassword);
    }
  }, [webdavLoaded, webdavUrl, webdavUsername, webdavPassword]);

  const persistForm = async (): Promise<boolean> => {
    setSavingConfig(true);
    try {
      await webdavSetConfig({
        url: formUrl.trim(),
        username: formUsername.trim(),
        password: formPassword,
      });
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      Alert.alert("本地配置保存失败", detail);
      return false;
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveConfig = async () => {
    setActiveAction("save");
    try {
      if (await persistForm()) {
        Alert.alert("已保存", "WebDAV 配置已保存");
      }
    } finally {
      setActiveAction(null);
    }
  };

  const handleTestSync = async () => {
    setActiveAction("test");
    try {
      if (!(await persistForm())) return;
      await webdavTestSync();
    } finally {
      setActiveAction(null);
    }
  };

  const handleAutoSyncChange = async (enabled: boolean) => {
    if (enabled && (!formUrl.trim() || !formUsername.trim() || !formPassword)) {
      Alert.alert("请先配置 WebDAV", "请填写并保存 WebDAV 地址、用户名和密码后再开启自动同步。");
      return;
    }
    if (!(await persistForm())) return;
    try {
      setSavingConfig(true);
      await setAutoSyncPlaylists(enabled);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      Alert.alert("自动同步设置保存失败", detail);
    } finally {
      setSavingConfig(false);
    }
  };

  /** 上传歌单历史；若云端较新或无法判定新旧被拦截，引导用户强制上传（对齐桌面端）。 */
  const runUploadPlaylists = async (force?: boolean) => {
    setActiveAction("uploadPlaylists");
    try {
      if (!(await persistForm())) return;
      await webdavUploadPlaylists(force);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (!force && error instanceof CloudSyncRefusalError) {
        const title = error instanceof CloudUploadConflictError ? "云端数据较新" : "上传已停止";
        Alert.alert(title, `${detail}\n\n是否用本地数据覆盖云端？`, [
          { text: "取消", style: "cancel" },
          {
            text: "强制上传",
            onPress: () => void runUploadPlaylists(true),
          },
        ]);
      }
    } finally {
      setActiveAction(null);
    }
  };

  const handleUploadPlaylists = () => {
    Alert.alert(
      "确认上传",
      "上传将用本地收藏、歌单和播放历史覆盖云端数据，是否继续？",
      [
        { text: "取消", style: "cancel" },
        {
          text: "上传",
          onPress: () => void runUploadPlaylists(),
        },
      ],
    );
  };

  /** 下载歌单历史；若云端数据较旧被拦截，引导用户强制下载（对齐桌面端）。 */
  const runDownloadPlaylists = async (force?: boolean) => {
    setActiveAction("downloadPlaylists");
    try {
      if (!(await persistForm())) return;
      await webdavDownloadPlaylists(force);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (!force && error instanceof CloudSyncRefusalError) {
        Alert.alert("云端数据较旧", `${detail}\n\n是否强制用云端数据合并本地？`, [
          { text: "取消", style: "cancel" },
          {
            text: "强制下载",
            onPress: () => void runDownloadPlaylists(true),
          },
        ]);
      }
    } finally {
      setActiveAction(null);
    }
  };

  const handleDownloadPlaylists = () => {
    Alert.alert(
      "确认下载",
      "从 WebDAV 下载将合并本地的收藏、歌单和播放历史（并集去重，保留本地独有内容），是否继续？",
      [
        { text: "取消", style: "cancel" },
        {
          text: "下载",
          onPress: () => void runDownloadPlaylists(),
        },
      ],
    );
  };

  /** 上传自定义音源；若云端较新或无法判定新旧被拦截，引导用户强制上传（对齐桌面端）。 */
  const runUploadSources = async (force?: boolean) => {
    setActiveAction("uploadSources");
    try {
      if (!(await persistForm())) return;
      await webdavUploadSources(force);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (!force && error instanceof CloudSyncRefusalError) {
        const title = error instanceof CloudUploadConflictError ? "云端数据较新" : "上传已停止";
        Alert.alert(title, `${detail}\n\n是否用本地音源覆盖云端？`, [
          { text: "取消", style: "cancel" },
          {
            text: "强制上传",
            onPress: () => void runUploadSources(true),
          },
        ]);
      }
    } finally {
      setActiveAction(null);
    }
  };

  const handleUploadSources = () => {
    Alert.alert(
      "确认上传",
      "上传将用本地自定义音源覆盖远端 user_apis.json，是否继续？",
      [
        { text: "取消", style: "cancel" },
        {
          text: "上传",
          onPress: () => void runUploadSources(),
        },
      ],
    );
  };

  /** 下载自定义音源；若云端数据较旧被拦截，引导用户强制下载（对齐桌面端）。 */
  const runDownloadSources = async (force?: boolean) => {
    setActiveAction("downloadSources");
    try {
      if (!(await persistForm())) return;
      await webdavDownloadSources(force);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (!force && error instanceof CloudSyncRefusalError) {
        Alert.alert("云端数据较旧", `${detail}\n\n是否强制用云端覆盖本地音源？`, [
          { text: "取消", style: "cancel" },
          {
            text: "强制下载",
            onPress: () => void runDownloadSources(true),
          },
        ]);
      }
    } finally {
      setActiveAction(null);
    }
  };

  const handleDownloadSources = () => {
    Alert.alert(
      "确认下载",
      "从 WebDAV 下载将覆盖本地自定义音源，是否继续？",
      [
        { text: "取消", style: "cancel" },
        {
          text: "下载",
          onPress: () => void runDownloadSources(),
        },
      ],
    );
  };

  const messageIsSuccess = webdavMessageKind === "success";

  return (
    <View style={styles.inlineContent}>
      {/* 配置区 */}
      <SettingsCard style={styles.card}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>
          WebDAV 配置
        </Text>
        <Text style={[styles.cardCaption, { color: palette.textMuted }]}>
          填写服务地址与账号信息，与桌面端兼容。
        </Text>

        <Text style={[styles.label, { color: palette.textMuted }]}>
          WebDAV 地址
        </Text>
        <TextInput
          style={[
            styles.input,
            {
              backgroundColor: palette.surfaceMuted,
              color: palette.text,
              borderColor: palette.border,
            },
          ]}
          value={formUrl}
          onChangeText={setFormUrl}
          placeholder="https://dav.jianguoyun.com/dav/"
          placeholderTextColor={palette.textSubtle}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="next"
          onSubmitEditing={() => usernameInputRef.current?.focus()}
          accessibilityLabel="WebDAV 地址"
          accessibilityHint="输入 WebDAV 服务地址，例如 https://dav.jianguoyun.com/dav/"
        />

        <Text style={[styles.label, { color: palette.textMuted }]}>
          用户名
        </Text>
        <TextInput
          ref={usernameInputRef}
          style={[
            styles.input,
            {
              backgroundColor: palette.surfaceMuted,
              color: palette.text,
              borderColor: palette.border,
            },
          ]}
          value={formUsername}
          onChangeText={setFormUsername}
          placeholder="用户名 / 邮箱"
          placeholderTextColor={palette.textSubtle}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="next"
          onSubmitEditing={() => passwordInputRef.current?.focus()}
          accessibilityLabel="WebDAV 用户名"
          accessibilityHint="输入 WebDAV 用户名或邮箱"
        />

        <Text style={[styles.label, { color: palette.textMuted }]}>
          密码 / 应用密码
        </Text>
        <View
          style={[
            styles.passwordWrap,
            {
              backgroundColor: palette.surfaceMuted,
              borderColor: palette.border,
            },
          ]}
        >
          <TextInput
            ref={passwordInputRef}
            style={[styles.passwordInput, { color: palette.text }]}
            value={formPassword}
            onChangeText={setFormPassword}
            placeholder="应用密码"
            placeholderTextColor={palette.textSubtle}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            secureTextEntry={!showPassword}
            accessibilityLabel="WebDAV 密码或应用密码"
            accessibilityHint={showPassword ? "密码当前明文显示" : "安全输入 WebDAV 密码或应用密码，输入内容将被隐藏"}
          />
          <Pressable
            onPress={() => setShowPassword((prev) => !prev)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={showPassword ? "隐藏密码" : "显示密码"}
            accessibilityState={{ selected: showPassword }}
            style={({ pressed }) => [styles.passwordToggle, pressed && { opacity: 0.65 }]}
          >
            {showPassword ? (
              <EyeOff size={18} color={palette.textMuted} />
            ) : (
              <Eye size={18} color={palette.textMuted} />
            )}
          </Pressable>
        </View>

        <View style={styles.buttonRow}>
          <ActionButton
            shrink
            small
            variant="brand"
            label="保存配置"
            disabled={actionsDisabled}
            loading={activeAction === "save"}
            onPress={() => void handleSaveConfig()}
            accessibilityLabel="保存 WebDAV 配置"
          />
          <ActionButton
            shrink
            small
            label="测试连接"
            disabled={actionsDisabled}
            loading={activeAction === "test"}
            onPress={() => void handleTestSync()}
            accessibilityLabel="测试 WebDAV 连接"
          />
        </View>
      </SettingsCard>

      {/* 歌单历史同步区 */}
      <SettingsCard style={styles.card}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>
          歌单历史同步
        </Text>
        <Text style={[styles.cardCaption, { color: palette.textMuted }]}>
          上传将覆盖远端收藏、歌单与播放历史；下载将与本地合并，保留本地独有内容。
        </Text>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={[styles.switchTitle, { color: palette.text }]}>自动同步歌单历史</Text>
            <Text style={[styles.switchCaption, { color: palette.textMuted }]}>应用启动时先合并云端数据，再上传本地结果</Text>
          </View>
          <Switch
            value={autoSyncPlaylists}
            onValueChange={(enabled) => void handleAutoSyncChange(enabled)}
            disabled={actionsDisabled}
            accessibilityRole="switch"
            accessibilityLabel="自动同步歌单历史"
            accessibilityState={{
              disabled: actionsDisabled,
              busy: savingConfig,
              checked: autoSyncPlaylists,
            }}
            style={styles.switchControl}
            trackColor={{ false: palette.border, true: palette.actionFill }}
            thumbColor={autoSyncPlaylists ? palette.onActionFill : palette.surface}
          />
        </View>

        <View style={styles.buttonRow}>
          <ActionButton
            shrink
            small
            label="上传歌单历史"
            loading={activeAction === "uploadPlaylists"}
            disabled={actionsDisabled}
            onPress={() => void handleUploadPlaylists()}
            accessibilityLabel="上传歌单历史到 WebDAV"
          />
          <ActionButton
            shrink
            small
            label="下载歌单历史"
            loading={activeAction === "downloadPlaylists"}
            disabled={actionsDisabled}
            onPress={handleDownloadPlaylists}
            accessibilityLabel="从 WebDAV 下载歌单历史"
          />
        </View>
      </SettingsCard>

      {/* 音源同步区 */}
      <SettingsCard style={styles.card}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>
          音源同步
        </Text>
        <Text style={[styles.cardCaption, { color: palette.textMuted }]}>
          上传或下载自定义音源，覆盖远端或本机的 user_apis.json。
        </Text>

        <View style={styles.buttonRow}>
          <ActionButton
            shrink
            small
            label="上传音源"
            loading={activeAction === "uploadSources"}
            disabled={actionsDisabled}
            onPress={() => void handleUploadSources()}
            accessibilityLabel="上传音源到 WebDAV"
          />
          <ActionButton
            shrink
            small
            label="下载音源"
            loading={activeAction === "downloadSources"}
            disabled={actionsDisabled}
            onPress={handleDownloadSources}
            accessibilityLabel="从 WebDAV 下载音源"
          />
        </View>
      </SettingsCard>

      {/* 同步状态 / 错误提示 */}
      <PlaybackHandoffControls palette={palette} disabled={actionsDisabled} prepare={persistForm} />
      {webdavMessage ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[
            styles.messageBox,
            {
              backgroundColor: messageIsSuccess
                ? palette.surfaceMuted
                : palette.dangerSurface,
            },
          ]}
        >
          <Text
            style={[
              styles.messageText,
              { color: messageIsSuccess ? palette.text : palette.danger },
            ]}
          >
            {webdavMessage}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 作为 section 内嵌进二级设置页时的容器样式
  inlineContent: {
    gap: spacing.s,
  },
  card: {
    gap: spacing.s,
  },
  cardTitle: {
    fontSize: typography.body,
    fontWeight: "700",
  },
  cardCaption: {
    fontSize: typography.caption,
    lineHeight: 17,
  },
  label: {
    fontSize: typography.meta,
    fontWeight: "500",
    marginTop: spacing.xs,
    marginBottom: spacing.xxs,
  },
  input: {
    minHeight: touch.minTarget,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.s,
    paddingVertical: spacing.xs,
    fontSize: typography.body,
  },
  passwordWrap: {
    minHeight: touch.minTarget,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingLeft: spacing.s,
    paddingRight: spacing.xxs,
  },
  passwordInput: {
    flex: 1,
    minHeight: touch.minTarget,
    paddingVertical: spacing.xs,
    fontSize: typography.body,
  },
  passwordToggle: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  switchRow: {
    minHeight: touch.minTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s,
  },
  switchCopy: {
    flex: 1,
    minWidth: 0,
  },
  switchControl: {
    minWidth: touch.minTarget,
    minHeight: touch.minTarget,
  },
  switchTitle: {
    fontSize: typography.body,
    fontWeight: "600",
  },
  switchCaption: {
    fontSize: typography.caption,
    marginTop: 2,
  },
  buttonRow: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  messageBox: {
    padding: spacing.s,
    borderRadius: radius.sm,
  },
  messageText: {
    fontSize: typography.body,
    lineHeight: 20,
  },
});
