"""Bounded client declarations for Watch; never accept raw Jellyfin profiles."""
from copy import deepcopy
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class VideoCapability(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    codec: Literal["h264", "hevc", "vp8", "vp9", "av1"]
    max_height: int = Field(ge=144, le=4320)
    profiles: list[str] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def valid_profiles(self):
        allowed = {
            "h264": {"baseline", "constrained baseline", "main", "high"},
            "hevc": {"main", "main10", "main 10"},
            "vp8": set(), "vp9": {"profile 0", "profile 1", "profile 2", "profile 3"},
            "av1": {"main", "high", "professional"},
        }
        if any(p not in allowed[self.codec] for p in self.profiles):
            raise ValueError("unsupported codec profile")
        if len(set(self.profiles)) != len(self.profiles):
            raise ValueError("duplicate codec profile")
        return self


class NativeCapabilities(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["android-media3"]
    containers: list[Literal["mkv", "mp4", "m4v", "webm", "ts", "m2ts"]] = Field(min_length=1, max_length=6)
    video_codecs: list[VideoCapability] = Field(min_length=1, max_length=5)
    audio_codecs: list[Literal["aac", "mp3", "opus", "vorbis", "flac", "ac3", "eac3", "dts", "truehd"]] = Field(min_length=1, max_length=9)
    max_audio_channels: int = Field(ge=1, le=8)
    max_bitrate: int = Field(ge=64_000, le=120_000_000)
    # Accepted declarations only: G2 embedded-track selection is not implemented.
    subtitles: list[Literal["srt", "ass", "ssa", "vtt", "pgs"]] = Field(default_factory=list, max_length=5)
    switches_audio_in_file: bool = False

    @model_validator(mode="after")
    def unique_capabilities(self):
        for values in (self.containers, self.audio_codecs, self.subtitles,
                       [v.codec for v in self.video_codecs]):
            if len(set(values)) != len(values):
                raise ValueError("duplicate capability")
        return self

    def device_profile(self, browser: dict) -> dict:
        profile = deepcopy(browser)
        profile.update({
            "Name": "Atrium Android Media3",
            "MaxStreamingBitrate": self.max_bitrate,
            "MaxStaticBitrate": self.max_bitrate,
            "DirectPlayProfiles": [{
                "Type": "Video", "Container": ",".join(self.containers),
                "VideoCodec": ",".join(v.codec for v in self.video_codecs),
                "AudioCodec": ",".join(self.audio_codecs),
            }],
            "CodecProfiles": [],
        })
        for video in self.video_codecs:
            conditions = [{"Condition": "LessThanEqual", "Property": "Height",
                           "Value": str(video.max_height), "IsRequired": True}]
            if video.profiles:
                conditions.append({"Condition": "EqualsAny", "Property": "VideoProfile",
                                   "Value": "|".join(p.replace("main10", "main 10") for p in video.profiles),
                                   "IsRequired": True})
            profile["CodecProfiles"].append({"Type": "Video", "Codec": video.codec, "Conditions": conditions})
        profile["CodecProfiles"].append({"Type": "VideoAudio", "Conditions": [
            {"Condition": "LessThanEqual", "Property": "AudioChannels",
             "Value": str(self.max_audio_channels), "IsRequired": True},
        ]})
        profile["TranscodingProfiles"][0]["MaxAudioChannels"] = str(min(2, self.max_audio_channels))
        return profile
