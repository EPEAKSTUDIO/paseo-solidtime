/**
 * The pill's icon when the workspace has no project yet: the timer, in the theme's warning colour,
 * pulsing, so an unmapped workspace is noticed without reading the label.
 */
import type { PluginIconProps } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import { useEffect, useRef } from "react";
import { Animated, Easing, Platform, View } from "react-native";

const cache = new Map<string, ComponentType<PluginIconProps>>();

/** One component per colour, so the pill keeps the same icon (and its animation) across renders. */
export function glowIcon(color: string): ComponentType<PluginIconProps> {
  const cached = cache.get(color);
  if (cached) return cached;
  function GlowIcon({ size }: PluginIconProps) {
    const pulse = useRef(new Animated.Value(0)).current;
    useEffect(() => {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: Platform.OS !== "web" }),
          Animated.timing(pulse, { toValue: 0, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: Platform.OS !== "web" }),
        ]),
      );
      loop.start();
      return () => loop.stop();
    }, [pulse]);
    return (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        {/*
          A round halo behind the timer. It stays inside the icon's box: Paseo clips the icon there,
          and a shadow or a larger halo shows as a square.
        */}
        <Animated.View
          style={{
            position: "absolute",
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: color,
            opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0, 0.35] }),
            transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] }) }],
          }}
        />
        <Animated.View style={{ opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) }}>
          <Icon name="Timer" size={size} color={color} />
        </Animated.View>
      </View>
    );
  }
  cache.set(color, GlowIcon);
  return GlowIcon;
}
