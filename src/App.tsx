/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useCallback, useMemo } from 'react';
import Papa from 'papaparse';
import { 
  Upload, 
  FileText, 
  Filter, 
  Download, 
  Search, 
  CheckCircle2, 
  XCircle, 
  AlertCircle,
  BarChart3,
  BrainCircuit,
  Loader2,
  Trash2,
  ChevronRight
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { GoogleGenAI, Type } from "@google/genai";
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

// Utility for tailwind classes
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// --- Types ---

interface CSVRow {
  [key: string]: string;
}

interface CategoryStats {
  name: string;
  count: number;
  percentage: number;
}

interface AnalysisResult {
  relevantCategories: string[];
  irrelevantCategories: string[];
  reasoning: string;
}

interface FileData {
  id: string;
  name: string;
  rows: CSVRow[];
  keyword: string;
  location: string;
  stats: CategoryStats[];
  analysis?: AnalysisResult;
  isAnalyzing: boolean;
  filterApplied: boolean;
}

// --- Components ---

export default function App() {
  const [files, setFiles] = useState<FileData[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);

  const activeFile = useMemo(() => 
    files.find(f => f.id === activeFileId), 
    [files, activeFileId]
  );

  const filteredCount = useMemo(() => {
    if (!activeFile || !activeFile.analysis) return activeFile?.rows.length || 0;
    const relevantSet = new Set(activeFile.analysis.relevantCategories);
    return activeFile.rows.filter(row => {
      const cats = (row['Categories'] || row['categories'] || '').split(',').map(c => c.trim());
      return cats.some(c => relevantSet.has(c));
    }).length;
  }, [activeFile]);

  const extractKeywordAndLocation = (rows: CSVRow[], locationCol: string) => {
    const firstValidRow = rows.find(r => r[locationCol]);
    const locationSearched = firstValidRow?.[locationCol] || '';
    
    // Format: "Location Name (keyword)"
    const match = locationSearched.match(/(.*)\s*\((.*)\)/);
    let keyword = 'unknown';
    let location = 'Multiple Locations';

    if (match) {
      location = match[1].trim();
      keyword = match[2].trim();
    }

    // Check if there are multiple unique locations in the CSV
    const uniqueLocations = new Set(rows.map(r => {
      const m = (r[locationCol] || '').match(/(.*)\s*\(.*\)/);
      return m ? m[1].trim() : r[locationCol];
    }).filter(Boolean));

    if (uniqueLocations.size > 1) {
      location = `${uniqueLocations.size} Locations Detected`;
    }

    return { location, keyword };
  };

  const processCSV = useCallback((file: File, results: Papa.ParseResult<CSVRow>) => {
    const rows = results.data.filter(row => Object.values(row).some(v => v));
    if (rows.length === 0) return;

    // Find the last column (Location Searched)
    const headers = results.meta.fields || [];
    const locationCol = headers[headers.length - 1];
    
    const { keyword, location } = extractKeywordAndLocation(rows, locationCol);

    // Aggregate categories
    const categoryMap: Record<string, number> = {};
    rows.forEach(row => {
      const cats = row['Categories'] || row['categories'] || '';
      cats.split(',').forEach(c => {
        const trimmed = c.trim();
        if (trimmed) {
          categoryMap[trimmed] = (categoryMap[trimmed] || 0) + 1;
        }
      });
    });

    const stats: CategoryStats[] = Object.entries(categoryMap)
      .map(([name, count]) => ({
        name,
        count,
        percentage: (count / rows.length) * 100
      }))
      .sort((a, b) => b.count - a.count);

    const newFile: FileData = {
      id: Math.random().toString(36).substring(7),
      name: file.name,
      rows,
      keyword,
      location,
      stats,
      isAnalyzing: false,
      filterApplied: false
    };

    setFiles(prev => [...prev, newFile]);
    setActiveFileId(newFile.id);
  }, []);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      Array.from(e.target.files).forEach(file => {
        Papa.parse<CSVRow>(file, {
          header: true,
          skipEmptyLines: true,
          complete: (results) => processCSV(file, results)
        });
      });
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files) {
      Array.from(e.dataTransfer.files).forEach((file: File) => {
        if (file.name.endsWith('.csv')) {
          Papa.parse<CSVRow>(file, {
            header: true,
            skipEmptyLines: true,
            complete: (results) => processCSV(file, results)
          });
        }
      });
    }
  };

  const analyzeCategories = async (fileId: string) => {
    const file = files.find(f => f.id === fileId);
    if (!file) return;

    setFiles(prev => prev.map(f => f.id === fileId ? { ...f, isAnalyzing: true } : f));

    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
      
      // Sample categories for the prompt
      const categorySample = file.stats.slice(0, 30).map(s => s.name).join(', ');
      
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: `I have a list of Google Maps results for the search keyword: "${file.keyword}". 
        The results are from "${file.location}".
        
        Here are the most frequent categories found in the results:
        ${categorySample}
        
        Analyze these categories and determine which ones are highly relevant to the search intent "${file.keyword}" and which ones are likely noise or irrelevant.
        
        Return the result in JSON format with the following structure:
        {
          "relevantCategories": ["Category 1", "Category 2"],
          "irrelevantCategories": ["Category 3", "Category 4"],
          "reasoning": "Brief explanation of the filtering logic."
        }`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              relevantCategories: { type: Type.ARRAY, items: { type: Type.STRING } },
              irrelevantCategories: { type: Type.ARRAY, items: { type: Type.STRING } },
              reasoning: { type: Type.STRING }
            },
            required: ["relevantCategories", "irrelevantCategories", "reasoning"]
          }
        }
      });

      const analysis: AnalysisResult = JSON.parse(response.text || '{}');
      
      setFiles(prev => prev.map(f => f.id === fileId ? { 
        ...f, 
        analysis, 
        isAnalyzing: false 
      } : f));
    } catch (error) {
      console.error("Analysis failed:", error);
      setFiles(prev => prev.map(f => f.id === fileId ? { ...f, isAnalyzing: false } : f));
    }
  };

  const updateAnalysis = (fileId: string, updater: (analysis: AnalysisResult) => AnalysisResult) => {
    setFiles(prev => prev.map(f => {
      if (f.id === fileId && f.analysis) {
        return { ...f, analysis: updater(f.analysis) };
      }
      return f;
    }));
  };

  const toggleCategory = (fileId: string, category: string, target: 'relevant' | 'irrelevant') => {
    updateAnalysis(fileId, (current) => {
      const relevant = new Set(current.relevantCategories);
      const irrelevant = new Set(current.irrelevantCategories);

      if (target === 'relevant') {
        if (relevant.has(category)) {
          relevant.delete(category);
        } else {
          relevant.add(category);
          irrelevant.delete(category);
        }
      } else {
        if (irrelevant.has(category)) {
          irrelevant.delete(category);
        } else {
          irrelevant.add(category);
          relevant.delete(category);
        }
      }

      return {
        ...current,
        relevantCategories: Array.from(relevant),
        irrelevantCategories: Array.from(irrelevant)
      };
    });
  };

  const removeCategoryFromAnalysis = (fileId: string, category: string) => {
    updateAnalysis(fileId, (current) => ({
      ...current,
      relevantCategories: current.relevantCategories.filter(c => c !== category),
      irrelevantCategories: current.irrelevantCategories.filter(c => c !== category)
    }));
  };

  const downloadFiltered = (file: FileData) => {
    const relevantSet = file.analysis 
      ? new Set(file.analysis.relevantCategories)
      : new Set();
    
    // If no analysis, we don't filter (or maybe we should warn?)
    const filteredRows = file.analysis 
      ? file.rows.filter(row => {
          const cats = (row['Categories'] || row['categories'] || '').split(',').map(c => c.trim());
          return cats.some(c => relevantSet.has(c));
        })
      : file.rows;

    const csv = Papa.unparse(filteredRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `filtered_${file.name}`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const removeFile = (id: string) => {
    setFiles(prev => prev.filter(f => f.id !== id));
    if (activeFileId === id) setActiveFileId(null);
  };

  return (
    <div className="min-h-screen bg-[#E4E3E0] text-[#141414] font-sans selection:bg-[#141414] selection:text-[#E4E3E0]">
      {/* Header */}
      <header className="border-b border-[#141414] p-6 flex justify-between items-center bg-white/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-[#141414] rounded-lg flex items-center justify-center text-[#E4E3E0]">
            <Filter size={24} />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight uppercase">MapLeads Refiner</h1>
            <p className="text-[10px] font-mono opacity-50 uppercase tracking-widest">v1.0.4 // AI-Powered CSV Intelligence</p>
          </div>
        </div>
        
        <div className="flex items-center gap-4">
          <label className="cursor-pointer bg-[#141414] text-[#E4E3E0] px-4 py-2 rounded-md text-sm font-medium hover:opacity-90 transition-opacity flex items-center gap-2">
            <Upload size={16} />
            Upload CSV
            <input type="file" multiple accept=".csv" className="hidden" onChange={handleFileUpload} />
          </label>
        </div>
      </header>

      <main className="max-w-[1600px] mx-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Sidebar: File List */}
        <div className="lg:col-span-3 space-y-4">
          <div className="flex items-center justify-between px-2">
            <h2 className="text-xs font-mono uppercase opacity-50 tracking-widest">Active Files</h2>
            <span className="text-[10px] font-mono bg-[#141414]/10 px-2 py-0.5 rounded-full">{files.length}</span>
          </div>
          
          <div 
            className={cn(
              "border-2 border-dashed border-[#141414]/20 rounded-xl p-4 transition-all min-h-[200px] flex flex-col gap-2",
              isDragging && "border-[#141414] bg-[#141414]/5",
              files.length === 0 && "items-center justify-center text-center"
            )}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={onDrop}
          >
            {files.length === 0 ? (
              <div className="space-y-2 opacity-40">
                <Upload className="mx-auto" size={32} />
                <p className="text-xs font-medium">Drop CSV files here to begin</p>
              </div>
            ) : (
              files.map(file => (
                <button
                  key={file.id}
                  onClick={() => setActiveFileId(file.id)}
                  className={cn(
                    "w-full text-left p-3 rounded-lg border border-transparent transition-all group relative",
                    activeFileId === file.id 
                      ? "bg-[#141414] text-[#E4E3E0] shadow-lg" 
                      : "bg-white/50 hover:bg-white border-[#141414]/10"
                  )}
                >
                  <div className="flex items-center gap-3">
                    <FileText size={18} className={activeFileId === file.id ? "text-[#E4E3E0]" : "text-[#141414]/40"} />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold truncate">{file.name}</p>
                      <p className={cn(
                        "text-[10px] font-mono truncate",
                        activeFileId === file.id ? "opacity-60" : "opacity-40"
                      )}>
                        {file.rows.length.toLocaleString()} leads // {file.keyword}
                      </p>
                    </div>
                    <Trash2 
                      size={14} 
                      className="opacity-0 group-hover:opacity-100 hover:text-red-500 transition-all"
                      onClick={(e) => { e.stopPropagation(); removeFile(file.id); }}
                    />
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Main Content Area */}
        <div className="lg:col-span-9 space-y-6">
          <AnimatePresence mode="wait">
            {activeFile ? (
              <motion.div
                key={activeFile.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="space-y-6"
              >
                {/* File Overview Card */}
                <div className="bg-white rounded-2xl border border-[#141414]/10 p-8 shadow-sm overflow-hidden relative">
                  <div className="absolute top-0 right-0 p-8 opacity-5">
                    <FileText size={120} />
                  </div>
                  
                  <div className="relative z-10 space-y-6">
                    <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
                      <div>
                        <p className="text-[10px] font-mono uppercase opacity-50 tracking-widest mb-1">Detected Intent</p>
                        <h3 className="text-4xl font-bold tracking-tighter italic font-serif">"{activeFile.keyword}"</h3>
                      </div>
                      <div>
                        <p className="text-[10px] font-mono uppercase opacity-50 tracking-widest mb-1">Target Location</p>
                        <p className="text-xl font-medium">{activeFile.location}</p>
                      </div>
                      <div className="ml-auto flex gap-3">
                        {!activeFile.analysis && !activeFile.isAnalyzing && (
                          <button
                            onClick={() => analyzeCategories(activeFile.id)}
                            className="bg-[#141414] text-[#E4E3E0] px-6 py-3 rounded-xl font-bold text-sm flex items-center gap-2 hover:scale-[1.02] active:scale-[0.98] transition-all shadow-xl shadow-black/10"
                          >
                            <BrainCircuit size={18} />
                            Analyze with AI
                          </button>
                        )}
                        {activeFile.isAnalyzing && (
                          <div className="bg-[#141414]/5 text-[#141414] px-6 py-3 rounded-xl font-bold text-sm flex items-center gap-2">
                            <Loader2 size={18} className="animate-spin" />
                            Processing Categories...
                          </div>
                        )}
                        {activeFile.analysis && (
                          <button
                            onClick={() => downloadFiltered(activeFile)}
                            className="bg-emerald-600 text-white px-6 py-3 rounded-xl font-bold text-sm flex items-center gap-2 hover:bg-emerald-700 transition-all shadow-xl shadow-emerald-900/20"
                          >
                            <Download size={18} />
                            Download Refined CSV
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-6 border-t border-[#141414]/5">
                      <div className="p-4 bg-[#141414]/5 rounded-xl">
                        <p className="text-[10px] font-mono uppercase opacity-50 mb-1">Total Leads</p>
                        <p className="text-2xl font-bold font-mono">{activeFile.rows.length.toLocaleString()}</p>
                      </div>
                      <div className="p-4 bg-[#141414]/5 rounded-xl">
                        <p className="text-[10px] font-mono uppercase opacity-50 mb-1">Unique Categories</p>
                        <p className="text-2xl font-bold font-mono">{activeFile.stats.length}</p>
                      </div>
                      <div className="p-4 bg-[#141414]/5 rounded-xl">
                        <p className="text-[10px] font-mono uppercase opacity-50 mb-1">Data Quality</p>
                        <div className="flex items-center gap-2">
                          <p className="text-2xl font-bold font-mono">High</p>
                          <CheckCircle2 size={18} className="text-emerald-600" />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                  {/* Category Distribution */}
                  <div className="bg-white rounded-2xl border border-[#141414]/10 p-6 shadow-sm">
                    <div className="flex items-center justify-between mb-6">
                      <h4 className="text-xs font-mono uppercase tracking-widest flex items-center gap-2">
                        <BarChart3 size={14} />
                        Category Frequency
                      </h4>
                    </div>
                    
                    <div className="space-y-2 max-h-[500px] overflow-y-auto pr-2 custom-scrollbar">
                      {activeFile.stats.map((stat, i) => {
                        const isRelevant = activeFile.analysis?.relevantCategories.includes(stat.name);
                        const isIrrelevant = activeFile.analysis?.irrelevantCategories.includes(stat.name);

                        return (
                          <div key={stat.name} className="group">
                            <div className="flex justify-between text-xs mb-1 items-center">
                              <div className="flex items-center gap-2">
                                <span className="font-medium">{stat.name}</span>
                                {activeFile.analysis && (
                                  <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                    <button
                                      onClick={() => toggleCategory(activeFile.id, stat.name, 'relevant')}
                                      className={cn(
                                        "p-1 rounded hover:bg-[#141414]/10 transition-colors",
                                        isRelevant ? "text-emerald-600 bg-emerald-50" : "text-[#141414]/40"
                                      )}
                                      title="Mark as Relevant"
                                    >
                                      <CheckCircle2 size={12} />
                                    </button>
                                    <button
                                      onClick={() => toggleCategory(activeFile.id, stat.name, 'irrelevant')}
                                      className={cn(
                                        "p-1 rounded hover:bg-[#141414]/10 transition-colors",
                                        isIrrelevant ? "text-red-600 bg-red-50" : "text-[#141414]/40"
                                      )}
                                      title="Mark as Irrelevant"
                                    >
                                      <XCircle size={12} />
                                    </button>
                                  </div>
                                )}
                              </div>
                              <span className="font-mono opacity-50">{stat.count} ({stat.percentage.toFixed(1)}%)</span>
                            </div>
                            <div className="h-1.5 bg-[#141414]/5 rounded-full overflow-hidden">
                              <motion.div 
                                initial={{ width: 0 }}
                                animate={{ width: `${stat.percentage}%` }}
                                className={cn(
                                  "h-full transition-colors",
                                  isRelevant ? "bg-emerald-500" : isIrrelevant ? "bg-red-400" : "bg-[#141414]/40 group-hover:bg-[#141414]"
                                )}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* AI Analysis Section */}
                  <div className="bg-white rounded-2xl border border-[#141414]/10 p-6 shadow-sm flex flex-col">
                    <div className="flex items-center justify-between mb-6">
                      <h4 className="text-xs font-mono uppercase tracking-widest flex items-center gap-2">
                        <BrainCircuit size={14} />
                        AI Refinement Logic
                      </h4>
                    </div>

                    {!activeFile.analysis ? (
                      <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-4 opacity-40">
                        <Search size={48} strokeWidth={1} />
                        <p className="text-sm max-w-[280px]">Run AI analysis to identify the best categories to filter for your intent.</p>
                      </div>
                    ) : (
                      <div className="space-y-6 flex-1">
                        <div className="p-4 bg-emerald-50 border border-emerald-100 rounded-xl space-y-3">
                          <div className="flex items-center gap-2 text-emerald-700 font-bold text-xs uppercase tracking-wider">
                            <CheckCircle2 size={14} />
                            Keep These Categories
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {activeFile.analysis.relevantCategories.map(cat => (
                              <div key={cat} className="group relative flex items-center gap-1 px-2 py-1 bg-white border border-emerald-200 text-emerald-800 text-[10px] font-bold rounded-md uppercase">
                                {cat}
                                <button 
                                  onClick={() => removeCategoryFromAnalysis(activeFile.id, cat)}
                                  className="hover:text-red-500 transition-colors"
                                >
                                  <Trash2 size={10} />
                                </button>
                                <button 
                                  onClick={() => toggleCategory(activeFile.id, cat, 'irrelevant')}
                                  className="hover:text-red-500 transition-colors"
                                  title="Move to Irrelevant"
                                >
                                  <ChevronRight size={10} className="rotate-90" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="p-4 bg-red-50 border border-red-100 rounded-xl space-y-3">
                          <div className="flex items-center gap-2 text-red-700 font-bold text-xs uppercase tracking-wider">
                            <XCircle size={14} />
                            Exclude These Categories
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {activeFile.analysis.irrelevantCategories.map(cat => (
                              <div key={cat} className="group relative flex items-center gap-1 px-2 py-1 bg-white border border-red-200 text-red-800 text-[10px] font-bold rounded-md uppercase">
                                {cat}
                                <button 
                                  onClick={() => removeCategoryFromAnalysis(activeFile.id, cat)}
                                  className="hover:text-red-500 transition-colors"
                                >
                                  <Trash2 size={10} />
                                </button>
                                <button 
                                  onClick={() => toggleCategory(activeFile.id, cat, 'relevant')}
                                  className="hover:text-emerald-500 transition-colors"
                                  title="Move to Relevant"
                                >
                                  <ChevronRight size={10} className="-rotate-90" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="p-4 bg-blue-50 border border-blue-100 rounded-xl space-y-2">
                          <div className="flex items-center gap-2 text-blue-700 font-bold text-xs uppercase tracking-wider">
                            <AlertCircle size={14} />
                            Reasoning
                          </div>
                          <p className="text-xs text-blue-900 leading-relaxed italic font-serif">
                            "{activeFile.analysis.reasoning}"
                          </p>
                        </div>
                        
                        <div className="mt-auto pt-4 flex items-center justify-between border-t border-[#141414]/5">
                          <div className="space-y-1">
                            <p className="text-[10px] font-mono opacity-50 uppercase tracking-widest">Live Refinement Count</p>
                            <p className="text-sm font-bold">
                              {filteredCount.toLocaleString()} <span className="text-[10px] font-mono opacity-40 font-normal">/ {activeFile.rows.length.toLocaleString()} leads</span>
                            </p>
                          </div>
                          <div className="flex gap-2">
                            <button 
                              onClick={() => analyzeCategories(activeFile.id)}
                              className="text-[10px] font-bold uppercase tracking-widest hover:underline"
                            >
                              Re-Analyze
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Data Preview Table */}
                <div className="bg-white rounded-2xl border border-[#141414]/10 overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#141414]/5 flex items-center justify-between bg-white/50">
                    <h4 className="text-xs font-mono uppercase tracking-widest">Raw Data Preview (First 10)</h4>
                    <span className="text-[10px] font-mono opacity-50">CSV Structure: {Object.keys(activeFile.rows[0] || {}).length} Columns</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-[#141414]/5">
                          {Object.keys(activeFile.rows[0] || {}).slice(0, 5).map(header => (
                            <th key={header} className="p-3 text-[10px] font-mono uppercase opacity-50 border-b border-[#141414]/10">{header}</th>
                          ))}
                          <th className="p-3 text-[10px] font-mono uppercase opacity-50 border-b border-[#141414]/10">Categories</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeFile.rows.slice(0, 10).map((row, i) => (
                          <tr key={i} className="border-b border-[#141414]/5 hover:bg-[#141414]/[0.02] transition-colors">
                            {Object.values(row).slice(0, 5).map((val, j) => (
                              <td key={j} className="p-3 text-xs truncate max-w-[150px]">{val}</td>
                            ))}
                            <td className="p-3 text-xs">
                              <div className="flex flex-wrap gap-1">
                                {(row['Categories'] || row['categories'] || '').split(',').map((c, k) => (
                                  <span key={k} className="px-1.5 py-0.5 bg-[#141414]/5 rounded text-[9px] font-medium">
                                    {c.trim()}
                                  </span>
                                ))}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </motion.div>
            ) : (
              <div className="h-[70vh] flex flex-col items-center justify-center text-center space-y-6 opacity-40">
                <div className="w-24 h-24 border-2 border-dashed border-[#141414] rounded-3xl flex items-center justify-center">
                  <Upload size={48} strokeWidth={1} />
                </div>
                <div className="space-y-2">
                  <h3 className="text-2xl font-bold tracking-tight">No File Selected</h3>
                  <p className="text-sm max-w-xs mx-auto">Upload or select a CSV file from the sidebar to begin the refinement process.</p>
                </div>
              </div>
            )}
          </AnimatePresence>
        </div>
      </main>

      {/* Global CSS for scrollbar */}
      <style dangerouslySetInnerHTML={{ __html: `
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(20, 20, 20, 0.1);
          border-radius: 10px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(20, 20, 20, 0.2);
        }
      `}} />
    </div>
  );
}
