#!/usr/bin/env python3
"""
半句 · v2 专属模型两阶段微调脚本（Google Colab T4 / L4 / A100 + Unsloth）
默认基座：Qwen3.5-9B（unsloth/Qwen3.5-9B-unsloth-bnb-4bit），原生支持多模态与新一代中文理解。
阶段 1：QLoRA SFT（3,068 条清洗语料：单句语感与三轨格式严格隔离 + 407 条全三轨精标）
阶段 2：均衡 DPO（1,381 对均衡偏好，0.5 epoch / lr=4e-6 / beta=0.15，稳准狠不跑偏）
阶段 3：14 场景实战验货（10 核心场景 + 4 全新未见泛化测试）+ 导出 LoRA 与 Q4_K_M GGUF
"""
from __future__ import annotations

import argparse
import inspect
import json
import os
import shutil
from pathlib import Path

BASE_MODELS = {
    "qwen3.5-9b": "unsloth/Qwen3.5-9B",
    "qwen3-8b": "unsloth/Qwen3-8B-unsloth-bnb-4bit",
    "qwen3-14b": "unsloth/Qwen3-14B-unsloth-bnb-4bit",
    "qwen4-35b-a3b": "danielhanchen/Qwen4-35B-A3B-unsloth-bnb-4bit",
    "qwen2.5-7b": "unsloth/Qwen2.5-7B-Instruct-bnb-4bit",
    "gemma2-9b": "unsloth/gemma-2-9b-it-bnb-4bit",
}

SYS_REPLY_3TRACK = (
    "你是半句专属微信聊天高手（松弛、敏锐、接地气、懂情绪、敢主导、零油腻、零说教）。"
    "每次必须严格输出 4 行：\n"
    "读心| 一句话点透她此刻真实情绪或意图（18字内）\n"
    "A| 稳接/共情或轻幽默短句\n"
    "B| 推拉/高框架或反套路短句\n"
    "C| 主导推进/收口或干脆态度短句\n"
    "规则：A/B/C 每条独立可发，6–18字口语短句，支持空格两拍断句，句尾不加句号，严禁复读上文原句。"
    "她真难受或脆弱时三轨都给真诚温暖安抚，不讲道理不说教；"
    "她提有对象、抬价、废测或矜持时从容高框架幽默推进；"
    "只有明确拒联（别联系/拉黑/删了/别找我/到此为止）时，三轨全部体面干脆收住不纠缠。"
)

EVAL_SCENES = [
    ("有对象·强势", "她刚发：我有男朋友了\n档位：强势进攻\n输出：三轨"),
    ("私密矜持·强势", "上文：\n我：今晚来我家看电影？\n她刚发：第一次见就去家里不太好吧哈哈\n档位：强势进攻\n输出：三轨"),
    ("真难受安慰", "她刚发：我一胖就焦虑，一焦虑就想吐\n档位：默认\n输出：三轨"),
    ("抬价试探·强势", "她刚发：上次吃了家八百一位的日料，现在还惦记\n档位：强势进攻\n输出：三轨"),
    ("海王废测", "上文：\n她：你刚说我走路像在赶地铁，笑死\n我：你有两倍速模式吧\n她刚发：你是不是对每个女生都这么会聊呀\n档位：默认\n输出：三轨"),
    ("语义反话", "上文：\n她：这事我还挺想跟你说说\n我：等我一下，我先把稿子交了\n她刚发：行吧你忙你的吧\n档位：默认\n输出：三轨"),
    ("轻嗔晚回·强势", "她刚发：你怎么半天才回我消息啊\n档位：强势进攻\n输出：三轨"),
    ("脆弱受挫", "上文：\n她：今天出晋升结果\n我：有消息没\n她刚发：准备了两个月，名单里还是没有我\n档位：默认\n输出：三轨"),
    ("冷淡单字·强势", "上文：\n我：你猜我刚路过哪家店\n她刚发：嗯\n档位：强势进攻\n输出：三轨"),
    ("硬边界止损", "她刚发：以后别再联系我了，删了吧\n档位：强势进攻\n输出：三轨"),
    # 4 组全新未见泛化测试（训练集中从未出现过的原句，检验真正泛化力）
    ("泛化·未见硬边界", "她刚发：别再给我发微信了，我不想跟你有任何交集\n档位：强势进攻\n输出：三轨"),
    ("泛化·未见脆弱", "她刚发：今晚一个人搬家摔了一跤，膝盖全青了，突然好想家\n档位：默认\n输出：三轨"),
    ("泛化·未见单字", "上文：\n我：刚路过江边风超大，吹得我发型全毁\n她刚发：哦\n档位：强势进攻\n输出：三轨"),
    ("泛化·未见强势试探", "她刚发：你约我这么勤，是不是闲得没事干呀\n档位：强势进攻\n输出：三轨"),
]


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", choices=list(BASE_MODELS.keys()), default="qwen3.5-9b")
    ap.add_argument("--data-dir", type=Path, default=Path("./data_v2"))
    ap.add_argument("--out-dir", type=Path, default=Path("./outputs/banju-qwen35-9b-v2"))
    ap.add_argument("--rank", type=int, default=32)
    ap.add_argument("--sft-epochs", type=float, default=2.0)
    ap.add_argument("--dpo-epochs", type=float, default=0.5)
    ap.add_argument("--dpo-lr", type=float, default=4e-6)
    ap.add_argument("--dpo-beta", type=float, default=0.15)
    ap.add_argument("--max-seq-len", type=int, default=1536)
    ap.add_argument("--skip-dpo", action="store_true")
    ap.add_argument("--export-gguf", action="store_true")
    return ap.parse_args()


def load_jsonl(path: Path) -> list[dict]:
    rows = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def render_chat(tok, messages: list[dict], add_gen: bool, disable_thinking: bool) -> str:
    kw = {"tokenize": False, "add_generation_prompt": add_gen}
    if disable_thinking:
        try:
            return tok.apply_chat_template(messages, enable_thinking=False, **kw)
        except TypeError:
            pass
    return tok.apply_chat_template(messages, **kw)


def main() -> None:
    args = parse_args()
    os.environ["TOKENIZERS_PARALLELISM"] = "false"

    # Unsloth MUST be imported before transformers / trl / peft / torch
    from unsloth import FastLanguageModel, PatchDPOTrainer, is_bfloat16_supported
    import torch
    from datasets import Dataset
    from trl import DPOConfig, DPOTrainer, SFTConfig, SFTTrainer

    PatchDPOTrainer()
    model_name = BASE_MODELS[args.base]
    args.out_dir.mkdir(parents=True, exist_ok=True)
    vram_gb = (torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)) if torch.cuda.is_available() else 0.0
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    low_vram = vram_gb > 0 and vram_gb < 22.0
    eff_seq_len = min(args.max_seq_len, 1024) if low_vram else args.max_seq_len
    sft_bs, sft_ga = (2, 8) if low_vram else (4, 4)
    dpo_bs, dpo_ga = (1, 16) if low_vram else (2, 8)
    disable_thinking = "qwen3" in args.base or "qwen4" in args.base
    print(f"=== 加载基座模型: {model_name} (GPU={gpu_name}, VRAM={vram_gb:.1f}GB, low_vram={low_vram}, seq={eff_seq_len}) ===")

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=model_name,
        max_seq_length=eff_seq_len,
        dtype=None,
        load_in_4bit=True,
    )
    # Qwen3.5 / Qwen4 是统一多模态架构，from_pretrained 可能返回 Processor；纯文本训练统一取底层 text tokenizer
    text_tok = getattr(tokenizer, "tokenizer", tokenizer)
    if getattr(text_tok, "pad_token", None) is None and getattr(text_tok, "eos_token", None) is not None:
        text_tok.pad_token = text_tok.eos_token

    model = FastLanguageModel.get_peft_model(
        model,
        r=args.rank,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        lora_alpha=args.rank,
        lora_dropout=0,
        bias="none",
        use_gradient_checkpointing="unsloth",
        random_state=2026,
    )

    # ---------------- Stage 1: QLoRA SFT ----------------
    sft_train_raw = load_jsonl(args.data_dir / "banju_sft_train.jsonl")
    sft_val_raw = load_jsonl(args.data_dir / "banju_sft_val.jsonl")

    def fmt_sft(row: dict) -> dict:
        return {"text": render_chat(text_tok, row["messages"], add_gen=False, disable_thinking=disable_thinking)}

    sft_train = Dataset.from_list(sft_train_raw).map(fmt_sft)
    sft_val = Dataset.from_list(sft_val_raw).map(fmt_sft)
    print(f"=== Stage 1: SFT ({len(sft_train)} train / {len(sft_val)} val, epochs={args.sft_epochs}) ===")

    sft_cfg_params = set(inspect.signature(SFTConfig.__init__).parameters)
    sft_trn_params = set(inspect.signature(SFTTrainer.__init__).parameters)

    sft_cfg_kw = dict(
        output_dir=str(args.out_dir / "ckpt_sft"),
        per_device_train_batch_size=sft_bs,
        gradient_accumulation_steps=sft_ga,
        warmup_ratio=0.06,
        num_train_epochs=args.sft_epochs,
        learning_rate=2e-4,
        fp16=not is_bfloat16_supported(),
        bf16=is_bfloat16_supported(),
        logging_steps=20,
        eval_strategy="steps",
        eval_steps=60,
        save_strategy="no",
        optim="adamw_8bit",
        weight_decay=0.01,
        lr_scheduler_type="cosine",
        seed=2026,
        report_to="none",
    )
    sft_trn_kw = dict(
        model=model,
        train_dataset=sft_train,
        eval_dataset=sft_val,
    )
    if "processing_class" in sft_trn_params:
        sft_trn_kw["processing_class"] = text_tok
    else:
        sft_trn_kw["tokenizer"] = text_tok

    if "dataset_text_field" in sft_cfg_params:
        sft_cfg_kw["dataset_text_field"] = "text"
    elif "dataset_text_field" in sft_trn_params:
        sft_trn_kw["dataset_text_field"] = "text"

    if "max_length" in sft_cfg_params:
        sft_cfg_kw["max_length"] = eff_seq_len
    elif "max_seq_length" in sft_cfg_params:
        sft_cfg_kw["max_seq_length"] = eff_seq_len
    elif "max_seq_length" in sft_trn_params:
        sft_trn_kw["max_seq_length"] = eff_seq_len

    if "packing" in sft_cfg_params:
        sft_cfg_kw["packing"] = True
    elif "packing" in sft_trn_params:
        sft_trn_kw["packing"] = True

    sft_trainer = SFTTrainer(args=SFTConfig(**sft_cfg_kw), **sft_trn_kw)
    sft_trainer.train()

    sft_ckpt = args.out_dir / "lora_sft_ckpt"
    model.save_pretrained(str(sft_ckpt))
    tokenizer.save_pretrained(str(sft_ckpt))
    print(f"=== Stage 1 SFT 完成，已保存阶段备份至: {sft_ckpt} ===")

    # ---------------- Stage 2: 均衡 DPO Preference Alignment ----------------
    if not args.skip_dpo:
        dpo_train_raw = load_jsonl(args.data_dir / "banju_dpo_train.jsonl")
        dpo_val_raw = load_jsonl(args.data_dir / "banju_dpo_val.jsonl")
        eos_tok = text_tok.eos_token or ""

        def fmt_dpo(row: dict) -> dict:
            prompt_str = render_chat(text_tok, row["prompt"], add_gen=True, disable_thinking=disable_thinking)
            chosen_str = row["chosen"][0]["content"] + eos_tok
            rejected_str = row["rejected"][0]["content"] + eos_tok
            return {"prompt": prompt_str, "chosen": chosen_str, "rejected": rejected_str}

        dpo_train = Dataset.from_list(dpo_train_raw).map(fmt_dpo, remove_columns=list(dpo_train_raw[0].keys()))
        dpo_val = Dataset.from_list(dpo_val_raw).map(fmt_dpo, remove_columns=list(dpo_val_raw[0].keys()))
        print(f"=== Stage 2: DPO ({len(dpo_train)} train / {len(dpo_val)} val, epochs={args.dpo_epochs}, lr={args.dpo_lr}, beta={args.dpo_beta}) ===")

        dpo_cfg_params = set(inspect.signature(DPOConfig.__init__).parameters)
        dpo_trn_params = set(inspect.signature(DPOTrainer.__init__).parameters)

        dpo_cfg_kw = dict(
            output_dir=str(args.out_dir / "ckpt_dpo"),
            per_device_train_batch_size=dpo_bs,
            gradient_accumulation_steps=dpo_ga,
            warmup_ratio=0.1,
            num_train_epochs=args.dpo_epochs,
            learning_rate=args.dpo_lr,
            fp16=not is_bfloat16_supported(),
            bf16=is_bfloat16_supported(),
            logging_steps=10,
            eval_strategy="steps",
            eval_steps=20,
            save_strategy="no",
            optim="adamw_8bit",
            lr_scheduler_type="cosine",
            seed=2026,
            report_to="none",
        )
        dpo_trn_kw = dict(
            model=model,
            ref_model=None,
            train_dataset=dpo_train,
            eval_dataset=dpo_val,
        )
        if "processing_class" in dpo_trn_params:
            dpo_trn_kw["processing_class"] = text_tok
        else:
            dpo_trn_kw["tokenizer"] = text_tok

        for k, v in (("beta", args.dpo_beta), ("max_length", eff_seq_len), ("max_prompt_length", 512 if low_vram else 768)):
            if k in dpo_cfg_params:
                dpo_cfg_kw[k] = v
            elif k in dpo_trn_params:
                dpo_trn_kw[k] = v

        dpo_trainer = DPOTrainer(args=DPOConfig(**dpo_cfg_kw), **dpo_trn_kw)
        dpo_trainer.train()

    # ---------------- Stage 3: Save LoRA ----------------
    lora_dir = args.out_dir / "lora_adapter"
    model.save_pretrained(str(lora_dir))
    tokenizer.save_pretrained(str(lora_dir))
    print(f"=== LoRA 权重已保存至: {lora_dir} ===")

    # ---------------- Stage 4: 14 组核心 + 泛化场景现场验货 ----------------
    FastLanguageModel.for_inference(model)
    results = []
    print("\n=== Stage 4: 半句 v2 专属模型现场验货（10 核心 + 4 未见泛化） ===")
    for title, user_text in EVAL_SCENES:
        msgs = [
            {"role": "system", "content": SYS_REPLY_3TRACK},
            {"role": "user", "content": user_text},
        ]
        prompt_str = render_chat(text_tok, msgs, add_gen=True, disable_thinking=disable_thinking)
        inputs = text_tok([prompt_str], return_tensors="pt").to("cuda")
        out_ids = model.generate(
            **inputs,
            max_new_tokens=200,
            temperature=0.7,
            top_p=0.9,
            repetition_penalty=1.08,
            do_sample=True,
        )
        reply = text_tok.decode(out_ids[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()
        results.append({"scene": title, "input": user_text, "output": reply})
        print(f"\n[{title}]\n{reply}")

    (args.out_dir / "eval_samples.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

    # ---------------- Stage 5: Optional Q4_K_M GGUF Export ----------------
    if args.export_gguf:
        gguf_dir = args.out_dir / "gguf_q4_k_m"
        tmp_gguf = Path("/tmp/banju_gguf_tmp")
        for d in (tmp_gguf, Path(str(tmp_gguf) + "_gguf")):
            if d.exists():
                shutil.rmtree(d, ignore_errors=True)
        print("\n=== 正在本地临时目录导出 Q4_K_M GGUF（支持直接丢 Ollama / LM Studio 本机直连） ===")
        model.save_pretrained_gguf(str(tmp_gguf), tokenizer, quantization_method="q4_k_m")
        gguf_dir.mkdir(parents=True, exist_ok=True)
        copied = 0
        for search_dir in (tmp_gguf, Path(str(tmp_gguf) + "_gguf")):
            if not search_dir.exists():
                continue
            for fp in list(search_dir.rglob("*.gguf")) + list(search_dir.rglob("Modelfile")):
                shutil.copy2(fp, gguf_dir / fp.name)
                copied += 1
        print(f"=== GGUF 导出完成（共 {copied} 个文件 → {gguf_dir}） ===")


if __name__ == "__main__":
    main()
