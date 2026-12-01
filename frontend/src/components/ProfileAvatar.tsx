import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { builtinAvatarSource, type ProfileAvatar as Avatar } from "@/src/core/profiles";
import { fonts } from "@/src/theme";

/**
 * A profile picture in a circle: one of the built-in pictures, or the person's
 * own photo (already shrunk to under 100 KB when it was chosen). If a photo
 * file is missing, the first letter of the name shows instead.
 */
export function ProfileAvatar({ avatar, name, size }: { avatar: Avatar; name: string; size: number }) {
  const [failed, setFailed] = useState(false);
  const source = avatar.kind === "builtin" ? builtinAvatarSource(avatar.id) : failed ? null : { uri: avatar.uri };
  const round = { width: size, height: size, borderRadius: size / 2 };
  return (
    // Built-in pictures are glass bubbles with their own edge: no backing color behind them.
    <View style={[styles.frame, avatar.kind === "builtin" && styles.clear, round]}>
      {source ? (
        <Image
          source={source}
          style={round}
          contentFit="cover"
          // Small pictures: keep them in memory only while shown, never full size.
          cachePolicy="memory-disk"
          allowDownscaling
          recyclingKey={avatar.kind === "builtin" ? avatar.id : avatar.uri}
          onError={() => setFailed(true)}
        />
      ) : (
        <Text style={[styles.initial, { fontSize: Math.round(size * 0.42) }]}>{(name.trim()[0] || "?").toUpperCase()}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: "#5B2BB5" },
  clear: { backgroundColor: "transparent" },
  initial: { color: "#fff", fontFamily: fonts.bold },
});
