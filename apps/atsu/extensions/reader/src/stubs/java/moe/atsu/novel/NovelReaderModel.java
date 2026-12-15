package moe.atsu.novel;

public abstract class NovelReaderModel {
    public abstract NovelTts tts(android.content.Context context);
    public abstract NovelTts getTts();
}
