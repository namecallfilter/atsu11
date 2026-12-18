package moe.atsu.novel;

public abstract class NovelTts {
    public enum Status { Idle, Loading, Playing, Paused }
    public static class Spoken {
        public int paragraph, start;
        public Spoken(String chapterId, int paragraph, int start, int end, String text, int count) {}
    }
    public NovelChapterStore store;
    public NovelSettings settings;
    public androidx.compose.runtime.ParcelableSnapshotMutableState spoken$delegate;
    public androidx.compose.runtime.ParcelableSnapshotMutableState following$delegate;
    public NovelReaderModel$tts$4$1 record;
    public long recordedAt;
    public abstract Status getStatus();
    public abstract void setStatus(Status status);
    public abstract Spoken getSpoken();
    public abstract void apply(NovelSettings settings);
    public abstract void queueNext(int skip, String chapter);
    public abstract boolean queue(NovelChapter chapter, int paragraph, int offset);
    public abstract void restart(int paragraph, int offset, String chapter);
    public abstract void pause();
    public abstract void end();
    public abstract void fail(String reason);
    public abstract void flush();
}
