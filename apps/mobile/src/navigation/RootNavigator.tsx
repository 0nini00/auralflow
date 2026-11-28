import React from "react";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { MainTabNavigator } from "@/navigation/MainTabNavigator";
import { SettingsNavigator } from "@/navigation/SettingsNavigator";
import {
  openAlbumDetailScreen,
  openLocalPlaylistDetailScreen,
  openPlayerScreen,
} from "@/navigation/navigationRef";
import type { RootStackParamList } from "@/navigation/types";
import { AlbumDetailScreen } from "@/screens/AlbumDetailScreen";
import { ArtistDetailScreen } from "@/screens/ArtistDetailScreen";
import { DailyRecommendScreen } from "@/screens/DailyRecommendScreen";
import { CloudDriveScreen } from "@/screens/CloudDriveScreen";
import { ImmersiveLyricsScreen } from "@/screens/ImmersiveLyricsScreen";
import { LikedSongsScreen } from "@/screens/LikedSongsScreen";
import { HistoryScreen } from "@/screens/HistoryScreen";
import { ListeningStatsScreen } from "@/screens/ListeningStatsScreen";
import { LocalPlaylistDetailScreen } from "@/screens/LocalPlaylistDetailScreen";
import { PersonalFmScreen } from "@/screens/PersonalFmScreen";
import { MvPlayerScreen } from "@/screens/MvPlayerScreen";
import { PlaylistDetailScreen } from "@/screens/PlaylistDetailScreen";
import { SearchFallbackDetailScreen } from "@/screens/SearchFallbackDetailScreen";
import { LeaderboardScreen } from "@/screens/LeaderboardScreen";
import { PlaylistSquareScreen } from "@/screens/PlaylistSquareScreen";
import { SimilarSongsScreen } from "@/screens/SimilarSongsScreen";

const Stack = createNativeStackNavigator<RootStackParamList>();

export function RootNavigator() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, animation: "slide_from_right" }}>
      <Stack.Screen name="MainTabs" component={MainTabNavigator} />

      <Stack.Screen
        name="Settings"
        component={SettingsNavigator}
        options={{ animation: "slide_from_right" }}
      />

      <Stack.Screen
        name="Player"
        options={{
          presentation: "fullScreenModal",
          // 开合转场由屏幕内部的封面飞入/飞回接管（react-native-reanimated），
          // 栈级滑动不再参与，避免与自绘转场叠加
          animation: "none",
        }}
      >
        {({ navigation }) => (
          <ImmersiveLyricsScreen visible onClose={() => navigation.goBack()} />
        )}
      </Stack.Screen>

      <Stack.Screen
        name="MvPlayer"
        options={{ presentation: "fullScreenModal", animation: "slide_from_bottom" }}
      >
        {({ navigation, route }) => (
          <MvPlayerScreen
            {...route.params}
            onBack={() => navigation.goBack()}
          />
        )}
      </Stack.Screen>

      <Stack.Screen name="DailyRecommend">
        {() => <DailyRecommendScreen onNavigateToPlayer={openPlayerScreen} />}
      </Stack.Screen>

      <Stack.Screen name="CloudDrive">
        {() => <CloudDriveScreen onNavigateToPlayer={openPlayerScreen} />}
      </Stack.Screen>

      <Stack.Screen name="PersonalFm">
        {() => <PersonalFmScreen onNavigateToPlayer={openPlayerScreen} />}
      </Stack.Screen>

      <Stack.Screen name="ArtistDetail">
        {({ navigation, route }) => (
          <ArtistDetailScreen
            artist={route.params.artist}
            onBack={() => navigation.goBack()}
            onNavigateToPlayer={openPlayerScreen}
            onOpenAlbum={(album) => openAlbumDetailScreen(album, route.params.artist)}
          />
        )}
      </Stack.Screen>

      <Stack.Screen name="AlbumDetail">
        {({ navigation, route }) => {
          const parentAlbum = {
            type: "album" as const,
            album: route.params.album,
            parentArtist: route.params.parentArtist ?? null,
          };
          return (
            <AlbumDetailScreen
              album={route.params.album}
              parentAlbum={parentAlbum}
              onBack={() => navigation.goBack()}
              onNavigateToPlayer={openPlayerScreen}
              onOpenArtist={(artistRoute) =>
                // 链式跳转必须 push：navigate 会回退到已存在的 ArtistDetail 旧实例
                // 并覆盖参数，返回键行为错乱（与详情页 open* 的 push 语义一致）
                navigation.push("ArtistDetail", { artist: artistRoute.artist })
              }
            />
          );
        }}
      </Stack.Screen>

      <Stack.Screen name="PlaylistDetail">
        {({ navigation, route }) => (
          <PlaylistDetailScreen
            playlist={route.params.playlist}
            onBack={() => navigation.goBack()}
            onNavigateToPlayer={openPlayerScreen}
          />
        )}
      </Stack.Screen>

      <Stack.Screen name="LocalPlaylistDetail">
        {({ navigation, route }) => (
          <LocalPlaylistDetailScreen
            playlistId={route.params.playlistId}
            onBack={() => navigation.goBack()}
            onNavigateToPlayer={openPlayerScreen}
            onOpenPlaylist={(playlistId) => openLocalPlaylistDetailScreen(playlistId)}
          />
        )}
      </Stack.Screen>

      <Stack.Screen name="LikedSongs">
        {({ navigation }) => (
          <LikedSongsScreen
            onBack={() => navigation.goBack()}
            onNavigateToPlayer={openPlayerScreen}
          />
        )}
      </Stack.Screen>

      <Stack.Screen name="History" component={HistoryScreen} />

      <Stack.Screen name="SearchFallbackDetail">
        {({ navigation, route }) => (
          <SearchFallbackDetailScreen
            detail={route.params.detail}
            onBack={() => navigation.goBack()}
            onNavigateToPlayer={openPlayerScreen}
          />
        )}
      </Stack.Screen>

      <Stack.Screen name="Leaderboard">
        {() => <LeaderboardScreen />}
      </Stack.Screen>

      <Stack.Screen name="PlaylistSquare">
        {() => <PlaylistSquareScreen />}
      </Stack.Screen>

      <Stack.Screen name="SimilarSongs">
        {({ navigation, route }) => (
          <SimilarSongsScreen
            songId={route.params.songId}
            songName={route.params.songName}
            onBack={() => navigation.goBack()}
          />
        )}
      </Stack.Screen>
      <Stack.Screen name="ListeningStats">
        {({ navigation }) => (
          <ListeningStatsScreen onBack={() => navigation.goBack()} />
        )}
      </Stack.Screen>
    </Stack.Navigator>
  );
}
