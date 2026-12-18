import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  Alert,
} from "react-native";
import { Heart, MessageCircle, Send, X } from "lucide-react-native";
import type { MusicInfo } from "@lx/core";
import type { ThemePalette } from "@/stores/themeStore";
import { fetchNeteaseComments, type SongComment } from "@/services/musicApi";
import { sendWyComment } from "@/services/wyPlaylistService";
import { useAccountStore } from "@/stores/accountStore";
import { CommentVoiceContent } from "@/components/CommentVoiceContent";
import { useCommentVoicePlayback } from "@/hooks/useCommentVoicePlayback";
import type { CommentVoiceItem, CommentVoiceState } from "@/services/commentVoiceController";
import { sheet } from "@/theme/sheetTokens";
import { radius } from "@/theme/tokens";

export interface ImmersiveCommentsSheetProps {
  visible: boolean;
  onClose: () => void;
  song?: MusicInfo | null;
  palette: ThemePalette;
  insetsBottom?: number;
}

const PAGE_SIZE = 20;

type CommentSort = "hot" | "latest";

/**
 * 热门 / 最新两个列表来自同一次请求：`hotComments` 是接口附带的一页热门
 * （不参与分页），`comments` 才是按时间倒序、可以 offset 翻页的正文列表。
 */
const SORT_TABS: ReadonlyArray<{ value: CommentSort; label: string }> = [
  { value: "hot", label: "热门" },
  { value: "latest", label: "最新" },
];

function formatCommentTime(createdAt: number): string {
  if (!createdAt || createdAt <= 0) return "";
  const diffSec = Math.floor((Date.now() - createdAt) / 1000);
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}天前`;
  return new Date(createdAt).toLocaleDateString("zh-CN");
}

function CommentRow({ comment, palette, playback, onToggle }: {
  comment: SongComment;
  palette: ThemePalette;
  playback: CommentVoiceState;
  onToggle: (item: CommentVoiceItem) => void;
}) {
  return (
    <View style={styles.row}>
      {comment.avatarUrl ? (
        <Image source={{ uri: comment.avatarUrl }} style={styles.avatar} />
      ) : (
        <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: palette.surfaceStrong }]}>
          <Text style={[styles.avatarFallbackText, { color: palette.textMuted }]}>
            {(comment.nickname || "?")[0]}
          </Text>
        </View>
      )}
      <View style={styles.rowBody}>
        <View style={styles.rowHeader}>
          <Text style={[styles.nickname, { color: palette.text }]} numberOfLines={1}>
            {comment.nickname}
          </Text>
          <View style={styles.likeWrap}>
            <Heart size={12} color={palette.textMuted} />
            {comment.likedCount > 0 ? (
              <Text style={[styles.likeCount, { color: palette.textMuted }]}>
                {comment.likedCount}
              </Text>
            ) : null}
          </View>
        </View>
        {comment.beReplied && comment.beReplied.length > 0 ? (
          <View>
            <Text style={[styles.replied, { color: palette.textMuted }]} numberOfLines={1}>回复 {comment.beReplied[0].nickname}：</Text>
            <CommentVoiceContent itemId={`reply:${comment.id}:0`} data={comment.beReplied[0]} palette={palette} playback={playback} onToggle={onToggle} compact />
          </View>
        ) : null}
        <CommentVoiceContent itemId={`comment:${comment.id}`} data={comment} palette={palette} playback={playback} onToggle={onToggle} />
        <Text style={[styles.time, { color: palette.textMuted }]}>
          {formatCommentTime(comment.createdAt)}
        </Text>
      </View>
    </View>
  );
}

/** 沉浸式播放器「评论」面板（网易云数据源） */
export function ImmersiveCommentsSheet({
  visible,
  onClose,
  song,
  palette,
  insetsBottom = 0,
}: ImmersiveCommentsSheetProps) {
  // 仅网易云（wy）曲目有真实评论 ID：wy 的 song.id 即网易云歌曲 ID
  // （gateway.trackId 是播放 url_id，可能非歌曲 ID，不作评论资源用）。
  const songId = song?.source === "wy" ? song.id : undefined;
  const voice = useCommentVoicePlayback(visible, songId);
  const handleClose = async () => {
    if (await voice.controller.stop(true)) onClose();
  };
  const handleToggleVoice = (item: CommentVoiceItem) => { void voice.controller.toggle(item); };
  const isLoggedIn = useAccountStore((state) => state.isLoggedIn);

  const [items, setItems] = useState<SongComment[]>([]);
  const [hotItems, setHotItems] = useState<SongComment[]>([]);
  const [sort, setSort] = useState<CommentSort>("hot");
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [inputText, setInputText] = useState("");
  const [sending, setSending] = useState(false);
  const requestSequenceRef = useRef(0);
  const currentSongIdRef = useRef(songId);
  const visibleRef = useRef(visible);

  currentSongIdRef.current = songId;
  visibleRef.current = visible;

  const load = async (offset: number, append: boolean) => {
    const requestedSongId = songId;
    if (!requestedSongId) return;

    const requestToken = ++requestSequenceRef.current;
    const isCurrentRequest = () =>
      requestToken === requestSequenceRef.current &&
      currentSongIdRef.current === requestedSongId &&
      visibleRef.current;

    if (!isCurrentRequest()) return;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchNeteaseComments(requestedSongId, offset, PAGE_SIZE);
      if (!isCurrentRequest()) return;
      setTotal(result.total);
      // 热门只在第一页取：接口不分页，翻页请求再写一次会把用户正在看的热门覆盖掉。
      if (!append) setHotItems(result.hotComments);
      setItems((prev) => (append ? [...prev, ...result.comments] : result.comments));
    } catch (e) {
      if (!isCurrentRequest()) return;
      setError(e instanceof Error ? e.message : String(e));
      if (!append) {
        setItems([]);
        setHotItems([]);
      }
    } finally {
      if (isCurrentRequest()) {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
      }
    }
  };

  // 打开或歌曲切换时重置并拉取第一页
  useEffect(() => {
    requestSequenceRef.current += 1;
    if (!visible || !songId) {
      setItems([]);
      setHotItems([]);
      setSort("hot");
      setTotal(0);
      setError(null);
      setLoading(false);
      setLoadingMore(false);
      setRefreshing(false);
    } else {
      void load(0, false);
    }

    return () => {
      requestSequenceRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, songId]);

  const handleLoadMore = () => {
    if (loading || loadingMore || items.length >= total) return;
    setLoadingMore(true);
    void load(items.length, true);
  };

  const handleRefresh = () => {
    setRefreshing(true);
    void load(0, false);
  };

  const handleSendComment = async () => {
    const content = inputText.trim();
    if (!content || !songId || sending) return;
    // 输入栏只在已登录时渲染：这里不必再处理未登录分支
    const submittedSongId = songId;
    setSending(true);
    try {
      await sendWyComment(submittedSongId, content, 1);
      if (currentSongIdRef.current !== submittedSongId || !visibleRef.current) return;
      setInputText("");
      // 发送成功后将新评论置顶（本地乐观展示），随后刷新真实列表。
      const optimistic: SongComment = {
        id: `local-${Date.now()}`,
        content,
        userId: "",
        nickname: "我",
        likedCount: 0,
        createdAt: Date.now(),
      };
      setTotal((prev) => prev + 1);
      setItems((prev) => [optimistic, ...prev]);
      // 刚发的评论只可能出现在「最新」，切过去让用户看到结果。
      setSort("latest");
      void load(0, false);
    } catch (e) {
      Alert.alert("评论失败", e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const visibleItems = sort === "hot" ? hotItems : items;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={() => { void handleClose(); }}
    >
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => { void handleClose(); }}
          accessibilityRole="button"
          accessibilityLabel="关闭评论弹窗"
        />
        <View style={[styles.sheet, { backgroundColor: palette.surface, paddingBottom: Math.max(insetsBottom, 16) + 8 }]}>
          <View style={styles.header}>
            <View style={styles.headerTitleWrap}>
              <MessageCircle size={18} color={palette.primaryInk} />
              <Text style={[styles.title, { color: palette.text }]} numberOfLines={1}>
                {song?.name ?? "评论"}
              </Text>
              {total > 0 ? (
                <Text style={[styles.count, { color: palette.textMuted }]}>({total})</Text>
              ) : null}
            </View>
            <Pressable
              onPress={() => { void handleClose(); }}
              hitSlop={14}
              style={({ pressed }) => [pressed && { opacity: 0.65 }]}
              accessibilityRole="button"
              accessibilityLabel="关闭评论"
            >
              <X size={20} color={palette.textMuted} />
            </Pressable>
          </View>

          <View style={styles.tabRow}>
            {SORT_TABS.map(({ value, label }) => {
              const active = sort === value;
              return (
                <Pressable
                  key={value}
                  onPress={() => setSort(value)}
                  style={({ pressed }) => [styles.tabButton, pressed && { opacity: 0.7 }]}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`${label}评论`}
                >
                  <Text
                    style={[
                      styles.tabText,
                      {
                        color: active ? palette.text : palette.textMuted,
                        fontWeight: active ? "700" : "500",
                      },
                    ]}
                  >
                    {label}
                  </Text>
                  <View
                    style={[
                      styles.tabIndicator,
                      { backgroundColor: active ? palette.primaryInk : "transparent" },
                    ]}
                  />
                </Pressable>
              );
            })}
          </View>

          {loading && visibleItems.length === 0 ? (
            <View style={styles.center}>
              <ActivityIndicator color={palette.primaryInk} />
            </View>
          ) : error ? (
            <View style={styles.center}>
              <MessageCircle size={36} color={palette.textMuted} />
              <Text style={[styles.emptyText, { color: palette.textMuted }]}>评论加载失败</Text>
              <Text style={[styles.errorText, { color: palette.textMuted }]}>{error}</Text>
              <Pressable
                onPress={() => void load(0, false)}
                hitSlop={8}
                style={({ pressed }) => [styles.retryButton, { borderColor: palette.border }, pressed && { opacity: 0.7 }]}
                accessibilityRole="button"
                accessibilityLabel="重试加载评论"
              >
                <Text style={[styles.retryText, { color: palette.primaryInk }]}>重试</Text>
              </Pressable>
            </View>
          ) : visibleItems.length === 0 ? (
            <View style={styles.center}>
              <MessageCircle size={36} color={palette.textMuted} />
              <Text style={[styles.emptyText, { color: palette.textMuted }]}>
                {sort === "hot" ? "还没有热门评论" : "还没有评论"}
              </Text>
              {sort === "hot" && items.length > 0 ? (
                <Pressable
                  onPress={() => setSort("latest")}
                  hitSlop={8}
                  style={({ pressed }) => [styles.retryButton, { borderColor: palette.border }, pressed && { opacity: 0.7 }]}
                  accessibilityRole="button"
                  accessibilityLabel="查看最新评论"
                >
                  <Text style={[styles.retryText, { color: palette.primaryInk }]}>查看最新评论</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <FlatList
              data={visibleItems}
              keyExtractor={(item, index) => `${item.id}-${index}`}
              extraData={voice.playback}
              renderItem={({ item }) => <CommentRow comment={item} palette={palette} playback={voice.playback} onToggle={handleToggleVoice} />}
              onEndReached={sort === "latest" ? handleLoadMore : undefined}
              onEndReachedThreshold={0.3}
              refreshing={refreshing}
              onRefresh={handleRefresh}
              ListFooterComponent={
                sort === "latest" && loadingMore ? (
                  <ActivityIndicator color={palette.primaryInk} style={styles.footer} />
                ) : null
              }
              ListEmptyComponent={null}
              contentContainerStyle={styles.listContent}
              style={styles.list}
            />
          )}

          {voice.player}
          {voice.playback.error ? <Text accessibilityRole="alert" style={[styles.errorText, { color: palette.danger }]}>{voice.playback.error}</Text> : null}

          {/* 评论输入栏：网易云曲目且已登录才渲染（未登录不展示需要账号的操作，也不留"登录后可评论"文案） */}
          {songId && isLoggedIn ? (
            <View style={[styles.inputBar, { borderTopColor: palette.border, backgroundColor: palette.surface }]}>
              <TextInput
                style={[styles.input, { backgroundColor: palette.surfaceMuted, color: palette.text }]}
                value={inputText}
                onChangeText={setInputText}
                placeholder="说点什么…"
                placeholderTextColor={palette.textSubtle}
                accessibilityLabel="发表评论"
                multiline
                maxLength={500}
                onSubmitEditing={() => void handleSendComment()}
              />
              <Pressable
                onPress={() => void handleSendComment()}
                disabled={sending || !inputText.trim()}
                hitSlop={14}
                style={({ pressed }) => [pressed && { opacity: 0.65 }]}
                accessibilityRole="button"
                accessibilityLabel="发送评论"
              >
                {sending ? (
                  <ActivityIndicator color={palette.primaryInk} size="small" />
                ) : (
                  <Send size={20} color={inputText.trim() ? palette.primaryInk : palette.textSubtle} />
                )}
              </Pressable>
            </View>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: sheet.scrim,
  },
  sheet: {
    maxHeight: "78%",
    borderTopLeftRadius: sheet.radius,
    borderTopRightRadius: sheet.radius,
    paddingTop: 12,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  headerTitleWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingRight: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: "700",
    flexShrink: 1,
  },
  count: {
    fontSize: 15,
  },
  tabRow: {
    flexDirection: "row",
    gap: 20,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  tabButton: {
    paddingVertical: 4,
    alignItems: "center",
  },
  tabText: {
    fontSize: 15,
  },
  tabIndicator: {
    marginTop: 4,
    height: 2,
    width: 20,
    borderRadius: 1,
  },
  list: {
    paddingHorizontal: 16,
  },
  listContent: {
    paddingBottom: 8,
  },
  row: {
    flexDirection: "row",
    paddingVertical: 12,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
  },
  avatarFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  avatarFallbackText: {
    fontSize: 20,
    fontWeight: "600",
  },
  rowBody: {
    flex: 1,
    marginLeft: 12,
  },
  rowHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  nickname: {
    fontSize: 15,
    fontWeight: "600",
    flexShrink: 1,
  },
  likeWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginLeft: 8,
  },
  likeCount: {
    fontSize: 12,
  },
  replied: {
    fontSize: 13,
    marginTop: 6,
  },
  time: {
    fontSize: 12,
    marginTop: 6,
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 60,
    paddingHorizontal: 24,
  },
  emptyText: {
    fontSize: 15,
    marginTop: 12,
  },
  errorText: {
    fontSize: 12,
    marginTop: 4,
    textAlign: "center",
  },
  retryButton: {
    marginTop: 16,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  retryText: {
    fontSize: 15,
    fontWeight: "600",
  },
  footer: {
    paddingVertical: 16,
  },
  inputBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 100,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
  },
});